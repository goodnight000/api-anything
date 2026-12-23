/**
 * Learning a read that answers a file: which captured request to learn, and the answer its redirects
 * led to. The op is learned from the request the site was asked, never from a redirect's target: that
 * is often a temporary address, signed for one download.
 */
import { asText } from "./codec.js";
import { answersFile, isPageType, mediaType } from "./files.js";
import { REDIRECT } from "./http.js";
import { matches } from "./match.js";
import type { Match } from "./spec.js";
import type { Exchange } from "./types.js";

/** The request `e` was redirected to: the next one the run sent to the address its answer names. */
function hopOf(exchanges: Exchange[], e: Exchange): Exchange | undefined {
  const at = e.response && REDIRECT.has(e.response.status) ? e.response.headers.location : undefined;
  if (!at || !URL.canParse(at, e.request.url)) return undefined;
  const to = new URL(at, e.request.url);
  to.hash = "";
  return exchanges.find((x) => x.id > e.id && x.request.url.split("#")[0] === to.href);
}

/** The request whose answer `e` ended on, its redirects followed; `e` itself when it had none. */
export function answeredBy(exchanges: Exchange[], e: Exchange): Exchange {
  let at = e;
  for (let n = 0; n < 20; n++) {
    const next = hopOf(exchanges, at);
    if (!next) break;
    at = next;
  }
  return at;
}

/** Loaded for the page's own looks: a file, though rarely the one a read is learned for. */
const DRESSING = new Set(["image", "font", "media", "stylesheet", "script"]);

/** A page or JSON is a file only when the site says it is a download. */
const isDownload = (e: Exchange) => /^\s*attachment\b/i.test(e.response?.headers["content-disposition"] ?? "");

function decoded(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return text;
  }
}

export interface FileRequest {
  id: number;
  /** the exchange that holds the file's own status and headers */
  answer: Exchange;
  /** set when the file is of a type that is one only where the spec names it (HTML, JSON) */
  accept?: string[];
  warnings: string[];
}

/**
 * The captured request to learn a file read from: the one picked (`id`), else the one `match` names or
 * that carries the most example values, among those answered with a type that is no text or as a
 * download. Throws, naming what was answered with a file, when there is none.
 */
export function fileRequest(
  exchanges: Exchange[],
  o: { id?: number; match?: Match; args: Record<string, unknown> },
): FileRequest {
  const answers = exchanges.map((e) => ({ e, answer: answeredBy(exchanges, e) }));
  const hops = new Set(answers.filter((x) => x.answer !== x.e).flatMap(({ e }) => hopOf(exchanges, e)!.id));
  const typeOf = (e: Exchange) => mediaType(e.response?.contentType);
  const isFile = (e: Exchange) =>
    !!e.response &&
    (answersFile({ format: "file" }, e.response.status, e.response.contentType) ||
      (e.response.status === 200 && isPageType(typeOf(e)) && isDownload(e)));
  const chosen = (x: { e: Exchange; answer: Exchange }, warnings: string[] = []): FileRequest => {
    const type = typeOf(x.answer);
    return { id: x.e.id, answer: x.answer, ...(isPageType(type) ? { accept: [type] } : {}), warnings };
  };
  const files = answers.filter(({ e, answer }) => !hops.has(e.id) && !e.aborted && isFile(answer));
  const shown = files.filter(({ e }) => !DRESSING.has(e.resourceType));
  const named = (l: typeof files) => l.map(({ e, answer }) => `${e.id} (${typeOf(answer) || "no type"})`).join(", ");
  const seen = shown.length ? `; answered with a file: ${named(shown.slice(0, 6))}` : "";

  if (o.id !== undefined) {
    const asked = answers.find((x) => x.e.id === o.id);
    if (!asked) throw new Error(`no captured request with id ${o.id}${seen}`);
    if (!isFile(asked.answer)) {
      const r = asked.answer.response;
      throw new Error(
        `request ${o.id} was ${r ? `answered HTTP ${r.status}, ${typeOf(asked.answer) || "no content type"}` : "not answered"}, which is no file${seen}`,
      );
    }
    if (!hops.has(asked.e.id)) return chosen(asked);
    const start = files.find((x) => x.answer === asked.answer);
    return start
      ? chosen(start, [
          `request ${o.id} is where request ${start.e.id} was redirected to (often a temporary address): learned request ${start.e.id}`,
        ])
      : chosen(asked);
  }

  const values = Object.values(o.args)
    .map((v) => asText(v).toLowerCase())
    .filter(Boolean);
  const carried = ({ e }: { e: Exchange }) => {
    const text = `${e.request.url}\n${decoded(e.request.url)}\n${e.request.body ?? ""}\n${decoded(e.request.body ?? "")}`;
    return values.filter((v) => text.toLowerCase().includes(v)).length;
  };
  const pool = o.match
    ? files.filter(({ e }) => matches(o.match!, e.request))
    : files.filter(({ answer }) => isDownload(answer) || !/^$|^text\/|javascript/.test(typeOf(answer)));
  const ranked = pool
    .map((x) => ({ ...x, carried: carried(x), dressing: DRESSING.has(x.e.resourceType) }))
    .filter((x) => o.match || x.carried || (!values.length && !x.dressing))
    .sort((a, b) => b.carried - a.carried || Number(a.dressing) - Number(b.dressing) || a.e.id - b.e.id);
  const [top, next] = ranked;
  if (!top)
    throw new Error(
      `no captured request ${o.match ? `that matches ${JSON.stringify(o.match)}` : values.length ? "that carries the example values" : ""} was answered with a file${seen}`.replace(
        / {2,}/,
        " ",
      ),
    );
  return chosen(
    top,
    next && next.carried === top.carried && next.dressing === top.dressing && next.e.request.url !== top.e.request.url
      ? [
          `ambiguous: requests ${named([top, next])} were both answered with a file; learned ${top.e.id}, pick another with --pick-request`,
        ]
      : [],
  );
}
