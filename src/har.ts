/**
 * A HAR 1.2 document as a capture: the exchanges the browser layer would record, so `add` can learn
 * from traffic the user already saved. Pure; the CLI reads the file and reports a bad one.
 */
import type { CaptureFile } from "./heal.js";
import type { Exchange, StoredCookie } from "./types.js";

/** A HAR file that cannot be read as one, saying which part is wrong (never a body's contents). */
export class HarError extends Error {}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const sameSite = (v: unknown): StoredCookie["sameSite"] => {
  const s = text(v)?.toLowerCase();
  return s === "strict" ? "Strict" : s === "lax" ? "Lax" : s === "none" ? "None" : undefined;
};

/** lower-cased names, as a capture has them; duplicate names keep every value. */
function headersOf(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(raw)) return out;
  for (const h of raw) {
    if (!isObject(h)) continue;
    const name = text(h.name)?.trim().toLowerCase();
    if (!name) continue;
    const value = text(h.value) ?? "";
    // A response's set-cookie lines are separate headers; joining them with a comma would split dates.
    out[name] = out[name] === undefined ? value : `${out[name]}${name === "set-cookie" ? "\n" : ", "}${value}`;
  }
  return out;
}

function bodyOf(content: Json | undefined): string | undefined {
  const body = text(content?.text);
  if (body === undefined) return undefined;
  if (text(content?.encoding)?.toLowerCase() !== "base64") return body;
  return Buffer.from(body, "base64").toString("utf8");
}

function postBody(post: unknown, headers: Record<string, string>): string | undefined {
  if (!isObject(post)) return undefined;
  const body = text(post.text);
  if (body !== undefined) return body;
  if (!Array.isArray(post.params)) return undefined;
  const encode = (headers["content-type"] ?? "").toLowerCase().includes("x-www-form-urlencoded");
  const pairs = post.params.flatMap((p) => {
    if (!isObject(p)) return [];
    const name = text(p.name);
    if (name === undefined) return [];
    const value = text(p.value) ?? "";
    return [`${encode ? encodeURIComponent(name) : name}=${encode ? encodeURIComponent(value) : value}`];
  });
  return pairs.length ? pairs.join("&") : undefined;
}

function resourceTypeOf(declared: unknown, contentType: string): string {
  const type = text(declared)?.toLowerCase();
  if (type) return type;
  if (/^text\/html/i.test(contentType)) return "document";
  if (/json|javascript|ecmascript/i.test(contentType)) return "xhr";
  if (/^text\/css/i.test(contentType)) return "stylesheet";
  if (/^image\//i.test(contentType)) return "image";
  if (/^font\//i.test(contentType)) return "font";
  return "other";
}

/** A HAR cookie's expires is an ISO date (or -1); a stored one is seconds since the epoch. */
function expiresAt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const date = text(value);
  const at = date === undefined ? Number.NaN : Date.parse(date);
  return Number.isNaN(at) ? -1 : Math.floor(at / 1000);
}

function cookieOf(raw: unknown, defaultDomain: string, defaultSecure: boolean): StoredCookie | undefined {
  if (!isObject(raw)) return undefined;
  const name = text(raw.name);
  const value = text(raw.value);
  if (!name || value === undefined) return undefined;
  const site = sameSite(raw.sameSite);
  return {
    name,
    value,
    domain: text(raw.domain) ?? defaultDomain,
    path: text(raw.path) ?? "/",
    expires: expiresAt(raw.expires),
    httpOnly: raw.httpOnly === true,
    secure: raw.secure === true || defaultSecure,
    ...(site ? { sameSite: site } : {}),
  };
}

/** `ct0=abc; Path=/; Domain=.example.com; Secure; HttpOnly; SameSite=Lax` */
function setCookieOf(header: string, url: URL, now: number): StoredCookie | undefined {
  const [pair, ...attributes] = header.split(";");
  const eq = pair?.indexOf("=") ?? -1;
  if (eq <= 0) return undefined;
  const cookie: StoredCookie = {
    name: pair!.slice(0, eq).trim(),
    value: pair!.slice(eq + 1).trim(),
    domain: url.hostname,
    path: "/",
    expires: -1,
    httpOnly: false,
    secure: url.protocol === "https:",
  };
  for (const attribute of attributes) {
    const at = attribute.indexOf("=");
    const key = (at < 0 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
    const value = at < 0 ? "" : attribute.slice(at + 1).trim();
    if (key === "domain" && value) cookie.domain = value.startsWith(".") ? value : `.${value}`;
    else if (key === "path" && value) cookie.path = value;
    else if (key === "expires") cookie.expires = expiresAt(value);
    else if (key === "max-age" && Number.isFinite(Number(value)))
      cookie.expires = Math.floor(now / 1000) + Number(value);
    else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "secure") cookie.secure = true;
    else if (key === "samesite") {
      const site = sameSite(value);
      if (site) cookie.sameSite = site;
    }
  }
  return cookie.name ? cookie : undefined;
}

/** Cookies in a request's `cookie` header, for a HAR that omits the structured `cookies` list. */
function headerCookies(header: string, url: URL): StoredCookie[] {
  return header.split(";").flatMap((pair) => {
    const eq = pair.indexOf("=");
    if (eq <= 0) return [];
    return [
      {
        name: pair.slice(0, eq).trim(),
        value: pair.slice(eq + 1).trim(),
        domain: url.hostname,
        path: "/",
        expires: -1,
        httpOnly: false,
        secure: url.protocol === "https:",
      },
    ];
  });
}

function putCookie(jar: Map<string, StoredCookie>, cookie: StoredCookie | undefined): void {
  if (cookie) jar.set(`${cookie.name}\0${cookie.domain.toLowerCase()}\0${cookie.path}`, cookie);
}

export interface HarOptions {
  /** the capture's id in messages; default "har" */
  id?: string;
  /** the capture's time, ms since the epoch */
  now?: number;
}

/**
 * Read a HAR 1.2 document as one capture run (`log.entries[]`, ids 1-based in file order).
 * Requests keep their headers, body and answer; the page comes from the document requests, and the
 * cookies the entries sent or set become the run's jar. No browser and no network.
 */
export function parseHar(value: unknown, options: HarOptions = {}): CaptureFile {
  const entries =
    isObject(value) && isObject(value.log) && Array.isArray(value.log.entries) ? value.log.entries : undefined;
  if (!entries) throw new HarError("this is not a HAR 1.2 file: expected log.entries[]");
  if (!entries.length) throw new HarError("this HAR holds no requests: log.entries is empty");
  const now = options.now ?? Date.now();
  const exchanges: Exchange[] = [];
  const jar = new Map<string, StoredCookie>();
  const pages: string[] = [];

  entries.forEach((raw, index) => {
    if (!isObject(raw)) throw new HarError(`HAR entry ${index + 1} is not an object`);
    const request = isObject(raw.request) ? raw.request : undefined;
    const method = text(request?.method)?.toUpperCase();
    const address = text(request?.url);
    if (!request || !method || !address) throw new HarError(`HAR entry ${index + 1} has no request method or URL`);
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new HarError(`HAR entry ${index + 1}'s request URL is not an absolute URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new HarError(`HAR entry ${index + 1}'s request URL is not http or https`);
    const headers = headersOf(request.headers);
    const response = isObject(raw.response) ? raw.response : undefined;
    const status = typeof response?.status === "number" ? response.status : undefined;
    const content = isObject(response?.content) ? response.content : undefined;
    const responseHeaders = headersOf(response?.headers);
    const contentType = text(content?.mimeType) ?? responseHeaders["content-type"] ?? "";
    const resourceType = resourceTypeOf(raw._resourceType, contentType);

    if (Array.isArray(request.cookies))
      for (const c of request.cookies) putCookie(jar, cookieOf(c, url.hostname, url.protocol === "https:"));
    const sent = headers.cookie;
    if (sent) for (const c of headerCookies(sent, url)) putCookie(jar, c);
    // A response's set-cookie is how a HAR keeps a session it started; take it as the browser would.
    for (const line of (responseHeaders["set-cookie"] ?? "").split("\n"))
      if (line) putCookie(jar, setCookieOf(line, url, now));

    const body = postBody(request.postData, headers);
    const answer = bodyOf(content);
    const exchange: Exchange = {
      id: index + 1,
      resourceType,
      request: { method, url: address, headers, ...(body !== undefined ? { body } : {}) },
    };
    if (status !== undefined)
      exchange.response = {
        status,
        headers: responseHeaders,
        ...(answer !== undefined ? { body: answer } : {}),
        contentType,
      };
    exchanges.push(exchange);
    if (resourceType === "document" || (/^text\/html/i.test(contentType) && method === "GET")) pages.push(address);
  });

  const page = pages.at(-1) ?? "";
  return {
    id: options.id ?? "har",
    at: new Date(now).toISOString(),
    url: page,
    exchanges,
    cookies: [...jar.values()],
    finalUrl: page,
    ...(pages.length ? { locations: [...new Set(pages)] } : {}),
  };
}
