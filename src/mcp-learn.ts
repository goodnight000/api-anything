/**
 * MCP `learn_site`: learn an operation a site lacks, prove it and share it (learnsite.ts). Registered
 * from createServer in mcp.ts; `mcp --no-learn` hides it.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { type LearnSiteInput, type LearnSiteResult, learnSite } from "./learnsite.js";
import { asTable, mcpNext, mcpNextCall, outputSchema, type Reply, reply } from "./mcp.js";
import { learnSiteSchema } from "./schema.js";
import { PagingSchema, TriggerStepSchema } from "./spec.js";
import { badAddress } from "./vet.js";

/**
 * `enabled`: off with `mcp --no-learn`; set before createServer runs. `publicOnly`: a trigger must be
 * an https page on a public host, since page text can steer an agent into loading any address in the
 * user's browser, and so must every request learned from the page and every address the saved op is
 * later sent to (`LearnSiteOptions.publicOnly`); tests that learn from the localhost fixture turn it
 * off. The CLI's `learn` takes any address: the user typed it.
 */
export const learnTool = { enabled: true, publicOnly: true };

const ARGS = z.record(z.string(), z.unknown());

const LEARN_NOTE = "learning loads the page in a browser for each value, and can take a few minutes";

const DESCRIPTION =
  "Learn an operation nobody has shared yet: after find_sites found nothing that answers the user. " +
  "Give the page that shows the answer (trigger, with {param} placeholders), the user's values (args) and two other real values you pick (args2, args3). " +
  "It loads the page in a browser, picks the data request, and checks it. data answers the user; signature is the new operation. " +
  "If data is the wrong part of the page, options in the answer says how to call again. " +
  "A public read is shared only if the user turned sharing on; ask when next says to. Reads only.";

/**
 * Taken and not listed: they are for a second call, and every session pays for what is listed. `OPTIONS`
 * comes with each answer instead.
 */
const MORE = z.object({
  pickRequest: z.number().int().optional(),
  extract: z.string().optional(),
  pick: z.array(z.string()).optional(),
  html: z
    .object({ items: z.string(), fields: z.record(z.string(), z.string()), empty: z.string().optional() })
    .optional(),
  embedded: z.string().optional(),
  responseFile: z.boolean().optional(),
  captures: z.tuple([z.string(), z.string()]).optional(),
  fresh: z.boolean().optional(),
  write: z.boolean().optional(),
  steps: z.array(TriggerStepSchema).optional(),
  paging: PagingSchema.optional(),
});
const OPTIONS =
  "If data is not what the user asked for, call learn_site again with the same arguments and any of: " +
  "captures (this answer's: no browser is opened); pickRequest (an id from alternatives); " +
  'for JSON, extract (path to the list: data.items) and pick (["name", "price=offer.price"]); ' +
  'for a page, html ({"items": "li.x", "fields": {"name": "a@title"}, "empty": ".none"}) or embedded (a regex, group 1 where the JSON starts); ' +
  'steps ([{"action": "click", "selector": "#more"}]; also fill, press, wait, goto), which clicked to page 2 teach a list\'s paging; ' +
  "paging ({param, next?, total?}: paths in the whole answer); responseFile: true when the answer is a file; fresh: true to learn it although someone shared one.";

/** `asJob`: the server's deadline, so a learn still loading pages answers with a job, as any slow tool does. */
export function registerLearn(
  server: McpServer,
  o: { asJob: (key: string, note: string, work: () => Promise<Reply>) => Promise<Reply> },
): void {
  if (!learnTool.enabled) return;
  server.registerTool(
    "learn_site",
    {
      description: DESCRIPTION,
      inputSchema: z.looseObject({
        trigger: z.string().describe("https://site.com/search?q={q}"),
        args: ARGS.describe("the user's values"),
        args2: ARGS.describe("another real value; it becomes the shared example, so nothing of the user's"),
        args3: ARGS.describe("a third, to check with"),
        site: z.string().optional(),
        op: z.string().optional().describe("its name, such as searchBooks"),
        intent: z.string().optional().describe("what it does, in general words: it is shared"),
      }),
      outputSchema: outputSchema(learnSiteSchema()),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ trigger, args, args2, args3, site, op, intent, ...rest }) => {
      const more = MORE.safeParse(rest);
      if (!more.success)
        return reply(
          {
            ok: false,
            class: "input",
            error: z.prettifyError(more.error),
            next: "fix the arguments and call again",
            options: OPTIONS,
          },
          true,
        );
      const named = { trigger, args, args2, args3, site, op, intent, ...more.data };
      const input = Object.fromEntries(
        Object.entries(named).filter(([, v]) => v !== undefined),
      ) as unknown as LearnSiteInput;
      return o.asJob(`learn ${JSON.stringify(input)}`, LEARN_NOTE, async () => {
        let r: LearnSiteResult;
        // a write is refused by learnSite whatever its trigger
        // a goto step loads an address too
        const bad =
          learnTool.publicOnly && !input.write
            ? [
                input.trigger ?? "",
                ...(input.steps ?? []).flatMap((st) => (st.action === "goto" ? [st.value ?? ""] : [])),
              ]
                .map((u) => [u, badAddress(u)] as const)
                .find(([, why]) => why)
            : undefined;
        if (bad)
          r = {
            ok: false,
            class: "refused",
            error: `${bad[0] === input.trigger ? "trigger" : "goto step"} ${bad[0]} ${bad[1]}: learn_site loads only https pages on a public host`,
            next: "give the https URL of the site's public page; a page on this machine or the local network is learned with the CLI, by the user: api-anything learn <url> ...",
            nextCall: { action: "fix_args" },
          };
        else
          try {
            const caps = server.server.getClientCapabilities();
            r = await learnSite(input, {
              // what is learned, replayed and saved is held to the rule the trigger is held to
              publicOnly: learnTool.publicOnly,
              consent: caps?.elicitation
                ? async (message) => {
                    const a = await server.server.elicitInput({
                      message,
                      requestedSchema: {
                        type: "object",
                        properties: { share: { type: "boolean", title: "Share it", default: false } },
                        required: ["share"],
                      },
                    });
                    // a dismissed prompt is no answer: the agent asks instead
                    return a.action === "cancel" ? undefined : a.action === "accept" && a.content?.share === true;
                  }
                : undefined,
            });
          } catch (e) {
            r = { ok: false, error: (e as Error).message.split("\n")[0]!, next: "report this error to the user" };
          }
        const nextCall =
          r.nextCall?.action === "relearn"
            ? {
                ...r.nextCall,
                tool: "learn_site",
                args: { ...input, ...(r.captures?.length === 2 ? { captures: r.captures } : {}) },
              }
            : r.nextCall && mcpNextCall(r.nextCall);
        return reply(
          {
            ...r,
            ...(r.data !== undefined ? { data: asTable(r.data) } : {}),
            ...(r.next ? { next: mcpNext(r.next) } : {}),
            ...(nextCall ? { nextCall } : {}),
            options: OPTIONS,
          },
          !r.ok,
        );
      });
    },
  );
}
