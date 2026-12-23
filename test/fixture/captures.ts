/** Capture files as `capture` saves them, made without a browser: what is done with a saved capture needs none. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Fixture, PUBLIC_BEARER } from "./server.js";

export const CSRF = "seeded-csrf-token-0123456789";
export const JAR = [
  { name: "ct0", value: CSRF, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false },
];

/** Saves the capture `id` in api-anything's home `home`. */
export function seedCapture(
  home: string,
  id: string,
  capture: { url: string; exchanges: unknown[]; [k: string]: unknown },
): void {
  mkdirSync(join(home, "captures"), { recursive: true });
  const file = { id, at: new Date().toISOString(), finalUrl: capture.url, cookies: JAR, ...capture };
  writeFileSync(join(home, "captures", `${id}.json`), JSON.stringify(file));
}

/** One request as the fixture's pages send it, and the fixture's answer to it. `form`: a POST's body. */
export async function answeredBy(
  fx: Fixture,
  id: number,
  resourceType: string,
  path: string,
  o: { cookie?: string; form?: string } = {},
) {
  const headers: Record<string, string> =
    resourceType === "document"
      ? {}
      : {
          "x-csrf-token": CSRF,
          authorization: PUBLIC_BEARER,
          cookie: [`ct0=${CSRF}`, ...(o.cookie ? [o.cookie] : [])].join("; "),
          referer: `${fx.url}/`,
          ...(o.form ? { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
        };
  const method = o.form ? "POST" : "GET";
  const res = await fetch(`${fx.url}${path}`, { method, headers, body: o.form });
  return {
    id,
    resourceType,
    request: { method, url: `${fx.url}${path}`, headers, ...(o.form ? { body: o.form } : {}) },
    response: {
      status: res.status,
      headers: {},
      contentType: res.headers.get("content-type") ?? "",
      body: await res.text(),
    },
  };
}
