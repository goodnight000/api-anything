/**
 * `api-anything client <site> --lang ts`: the module a spec writes, deterministically, with no
 * credential, example, note or write in it, and names that are valid TypeScript.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateClient } from "../src/clientgen.js";
import { parseSite } from "../src/spec.js";

const fixture = () =>
  parseSite({
    name: "contracts",
    baseUrl: "https://example.com",
    operations: [
      {
        name: "search",
        description: "Search the catalog",
        readOnly: true,
        request: { method: "GET", url: "https://example.com/search?q={q}&page={page}" },
        trigger: { url: "https://example.com/?q={q}" },
        match: { host: "example.com", path: "/search" },
        params: [
          { name: "q", example: "EXAMPLE-SENTINEL", pattern: ".+", hint: "search words" },
          { name: "page", type: "number", required: false, default: 1, min: 1, max: 10 },
          { name: "include-archived", type: "boolean", required: false },
        ],
        response: {
          extract: "data.hits",
          pick: ["id", "ratings=count", "slug=url~/([^/]+)$", "missing"],
          shape: {
            data: "object",
            "data.hits": "array",
            "data.hits[]": "object",
            "data.hits[].id": "string",
            "data.hits[].count": "number",
          },
        },
      },
      {
        name: "get-user",
        readOnly: true,
        request: { method: "GET", url: "https://example.com/users/{user-id}" },
        trigger: { url: "https://example.com/users/{user-id}" },
        match: { host: "example.com", path: "/users/*" },
        params: [{ name: "user-id" }, { name: "default", required: false }],
        response: { shape: { title: "string" } },
      },
      {
        name: "postComment",
        readOnly: false,
        request: { method: "POST", url: "https://example.com/comments" },
        trigger: { url: "https://example.com/" },
        match: { host: "example.com", path: "/comments" },
        params: [{ name: "text" }],
        response: { shape: {} },
      },
    ],
  });

test("a spec's reads become typed functions that call through api-anything", () => {
  const source = generateClient(fixture());
  assert.match(source, /import \{ call, type CallOptions, type CallResult \} from "api-anything";/);
  assert.match(source, /export const SITE = "contracts";/);
  assert.match(source, /View\["fields"\] extends undefined \? T : unknown/);
  assert.match(source, /export interface SearchItem \{/);
  assert.match(source, / {2}id\?: string;/);
  assert.match(source, / {2}ratings\?: number;/);
  assert.match(source, / {2}missing\?: unknown;/);
  assert.match(source, /export interface SearchArgs \{/);
  assert.match(source, / {2}q: string;/);
  assert.match(source, / {2}page\?: number;/);
  assert.match(source, / {2}includeArchived\?: boolean;/);
  assert.match(source, /export async function search<Options extends CallOptions/);
  assert.match(source, /values: SearchArgs,/);
  assert.match(source, /call\(SITE, "search", _args\(\{/);
  assert.match(source, / {4}q: values\.q,/);
  assert.match(source, / {4}page: values\.page,/);
  assert.match(source, / {4}"include-archived": values\.includeArchived,/);
  assert.match(source, /export async function getUser<Options extends CallOptions/);
  assert.match(source, /Operation `get-user`\./);
  assert.match(source, / {2}userId: string;/);
  assert.match(source, / {2}default_\?: string;/);
  assert.match(source, / {4}"user-id": values\.userId,/);
  assert.match(source, / {4}"default": values\.default_,/);
  assert.doesNotMatch(source, /postComment/);
  assert.match(source, /Writes are left out/);
});

test("no example, note or credential reaches the module", () => {
  const source = generateClient(fixture());
  assert.doesNotMatch(source, /EXAMPLE-SENTINEL|NOTE-SENTINEL|cookie|session:/i);
});

test("the same spec writes the same bytes, whatever order its operations are in", () => {
  const site = fixture();
  const source = generateClient(site);
  assert.equal(generateClient(site), source);
  site.operations.reverse();
  assert.equal(generateClient(site), source);
});

test("a site with no reads is refused", () => {
  const site = fixture();
  site.operations = site.operations.filter((o) => !o.readOnly);
  assert.throws(() => generateClient(site), /no read operations/);
});

test("operation and param names that are TypeScript keywords get a suffix", () => {
  const site = parseSite({
    name: "keywords",
    baseUrl: "https://example.com",
    operations: [
      {
        name: "delete",
        readOnly: true,
        request: { method: "GET", url: "https://example.com/items/{in}" },
        trigger: { url: "https://example.com/items/{in}" },
        match: { host: "example.com", path: "/items/*" },
        params: [{ name: "in" }, { name: "eval" }, { name: "get" }, { name: "__proto__", required: false }],
        response: { shape: { id: "string" } },
      },
    ],
  });
  const source = generateClient(site);
  assert.match(source, /export async function delete_<Options extends CallOptions/);
  assert.match(source, / {2}in_: string;/);
  assert.match(source, / {2}eval_: string;/);
  assert.match(source, / {2}get_: string;/);
  assert.match(source, /"in": values\.in_,/);
  assert.match(source, /"eval": values\.eval_,/);
  assert.match(source, /"get": values\.get_,/);
  assert.match(source, /\["__proto__"\]: values\.proto,/);
});

test("reads that sanitize to then never make the generated module a thenable", () => {
  const site = fixture();
  const op = site.operations[0]!;
  site.operations = [
    { ...op, name: "THEN" },
    { ...op, name: "then" },
  ];
  const source = generateClient(site);
  assert.doesNotMatch(source, /export async function then[<(]/);
  assert.match(source, /export async function then_</);
  assert.match(source, /export async function then_2</);
  assert.match(source, /call\(SITE, "THEN",/);
  assert.match(source, /call\(SITE, "then",/);
});

test("no-arg reads omit the args helper and unknown response hints stay unknown", () => {
  const site = fixture();
  site.operations = [site.operations[0]!];
  const op = site.operations[0]!;
  op.params = [];
  op.response = { format: "json", shape: { odd: "constructor" } };
  const source = generateClient(site);
  assert.doesNotMatch(source, /function _args/);
  assert.match(source, /odd\?: unknown;/);
  assert.match(source, /call\(SITE, "search", \{\}, \{ \.\.\.options, allowWrites: false \}\)/);
});
