/**
 * The maintainer's review queue: the versions installs uploaded that the registry holds for review, and
 * the decision on one.
 *
 *   npx tsx registry/review.ts <registry url>                      the queue, newest first
 *   npx tsx registry/review.ts <registry url> show <hash>          one version, its operation included
 *   npx tsx registry/review.ts <registry url> set <hash> <status>  candidate | live | blocked | archived | review
 *
 * `candidate` hands a version to the crowd: it is served and other installs' reports promote it. `live`
 * serves it as confirmed. A version runs with other people's sessions, so read its operation first
 * (CONTRIBUTING.md "Reviewing one"). The maintainer's token is read from ~/.api-anything-admin-token.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [url, command = "list", hash, status] = process.argv.slice(2);
const usage = "usage: npx tsx registry/review.ts <registry url> [show <hash> | set <hash> <status>]";
if (!url) throw new Error(usage);
const token = readFileSync(join(homedir(), ".api-anything-admin-token"), "utf8").trim();

async function ask(path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(new URL(path, url), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = (await res.json()) as { error?: string; reasons?: string[] };
  if (!res.ok)
    throw new Error(`${res.status} ${answer.error}${answer.reasons ? `: ${answer.reasons.join("; ")}` : ""}`);
  return answer;
}

interface Held {
  hash: string;
  site: string;
  domain: string;
  op: string;
  method: string | null;
  url: string | null;
  categories: string[];
  reasons: string[];
  cleanReplay?: string;
  createdAt: string;
}

if (command === "list") {
  let before: string | undefined;
  let shown = 0;
  for (;;) {
    const page = (await ask(`/v1/admin/review?limit=200${before ? `&before=${encodeURIComponent(before)}` : ""}`)) as {
      total: number;
      versions: Held[];
    };
    if (!shown) console.log(`${page.total} versions held for review`);
    for (const v of page.versions) {
      console.log(`\n${v.hash}\n  ${v.site} ${v.op}  ${v.method ?? "?"} ${v.url ?? "?"}`);
      console.log(`  ${v.createdAt.slice(0, 10)}  clean replay ${v.cleanReplay ?? "?"}  [${v.categories.join(", ")}]`);
      for (const r of v.reasons) console.log(`  - ${r}`);
    }
    shown += page.versions.length;
    before = page.versions.at(-1)?.createdAt;
    if (page.versions.length < 200 || !before) break;
  }
} else if (command === "show" && hash) {
  console.log(JSON.stringify(await ask(`/v1/admin/versions/${hash}`), null, 2));
} else if (command === "set" && hash && status) {
  console.log(JSON.stringify(await ask(`/v1/admin/versions/${hash}`, { status })));
} else throw new Error(usage);
