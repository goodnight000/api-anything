/**
 * MCP `learn_site`: learn an operation a site lacks, prove it and share it (learnsite.ts). Registered
 * from createServer in mcp.ts; `mcp --no-learn` hides it.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { type LearnSiteInput, type LearnSiteResult, learnSite } from "./learnsite.js";
import { asTable, listedAs, mcpNext, mcpNextCall, outputSchema, type Reply, reply } from "./mcp.js";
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
  "If data is the wrong part of the page, call again with the same args, the result's captures, and pickRequest from alternatives or a recipe (extract and pick, html, embedded). " +
  "When someone already shared an operation for the page, that is called instead (reused; fresh: true learns anyway). " +
  "steps that click to page 2 teach a list's paging. " +
  "A public read is shared only if the user turned sharing on; ask when next says to. Reads only. On failure follow next once.";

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
      inputSchema: {
        trigger: z.string().describe("https://site.com/search?q={q}"),
        args: ARGS.describe("the user's values"),
        args2: ARGS.describe("another real value; it becomes the shared example, so nothing of the user's"),
        args3: ARGS.describe("a third, to check with"),
        site: z.string().optional(),
        op: z.string().optional().describe("its name, such as searchBooks"),
        intent: z.string().optional().describe("what it does, in general words: it is shared"),
        pickRequest: z.number().int().optional().describe("an id from alternatives"),
        extract: z.string().optional().describe("path into the JSON: data.items"),
        pick: z.array(z.string()).optional().describe("fields per item; name=path renames"),
        html: z
          .object({ items: z.string(), fields: z.record(z.string(), z.string()), empty: z.string().optional() })
          .optional()
          .describe('css: {"items":"li.x","fields":{"name":"a@title"},"empty":".none"}'),
        embedded: z.string().optional().describe("regex for JSON in the page; group 1 is its start"),
        responseFile: z.boolean().optional().describe("the answer is a file"),
        captures: z.array(z.string()).min(2).max(2).optional().describe("an earlier result's"),
        fresh: z.boolean().optional(),
        write: z.boolean().optional().describe("not supported here"),
        steps: listedAs(z.array(TriggerStepSchema), {
          type: "array",
          items: { type: "object" },
          description:
            '[{"action":"click","selector":"#more"}]; actions: click, fill, press, wait (ms, selector or value), goto (value)',
        }).optional(),
        paging: listedAs(PagingSchema, {
          type: "object",
          description:
            "{param, next?, total?} when the automatic pick is wrong: next and total are paths in the whole answer",
        }).optional(),
      },
      outputSchema: outputSchema(learnSiteSchema()),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ captures, ...rest }) => {
      const input: LearnSiteInput = {
        ...rest,
        ...(captures && captures[0] !== undefined && captures[1] !== undefined
          ? { captures: [captures[0], captures[1]] }
          : {}),
      };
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
          },
          !r.ok,
        );
      });
    },
  );
}
