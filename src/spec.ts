/** Site spec schema: one JSON file per site, zod-validated. Unknown fields are stripped. */
import * as z from "zod";
import { parsePath } from "./extract.js";

/** A step through decoded request layers; see codec.ts. */
const Step = z
  .string()
  .regex(
    /^(path:\d+|(query|form|multipart)(\[\d+\])?:.+|header:.+|json:(\/.*)?|b64|body)$/,
    "step must be path:<i>, query:<k>, form:<k>, multipart:<k>, header:<n>, json:<pointer>, or body",
  );

export const RequestSchema = z.object({
  method: z.string(),
  url: z.string(),
  // Lower-cased, as the codec writes them: a hand-written "X-CSRF-Token" would otherwise be sent twice.
  headers: z
    .record(z.string(), z.string())
    .default({})
    .transform((h) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]))),
  body: z.string().optional(),
});

const SlotFields = z.object({
  param: z.string().optional(),
  ref: z
    .string()
    .regex(/^(cookie|session):.+/, "ref must be cookie:<name> or session:<name>")
    .optional(),
  at: z.array(Step).min(1),
  /** the leaf's text with `{param}` where the value goes (value is a substring of the leaf) */
  template: z.string().optional(),
  transform: z.enum(["strip-quotes", "url-decode"]).optional(),
  /** with a template: how the value is escaped inside the leaf (see codec.ts Escape) */
  escape: z.enum(["url", "json"]).optional(),
  /** leave the whole query or form key out of the request when the param is not given; without it the key goes empty or as stored */
  omit: z.literal(true).optional(),
});

/** `omit` takes a whole `key=value` out, so the key must be one param's own: another's value there would go with it. */
export const mayOmit = (s: { param?: string; at: string[]; template?: string }): boolean =>
  s.param !== undefined &&
  s.at.length === 1 &&
  /^(query|form)(\[\d+\])?:/.test(s.at[0]!) &&
  [...(s.template ?? "").matchAll(/\{\{|\}\}|\{([^{}]+)\}/g)].every((m) => !m[1] || m[1] === s.param);
const omitRule = [
  (s: Parameters<typeof mayOmit>[0] & { omit?: true }) => !s.omit || mayOmit(s),
  "omit is for one param's whole query or form key",
] as const;

/** A derived slot's lookup: the earlier request of the page that answers with the value, filled from the op's params. */
export const LookupSchema = z.object({
  request: RequestSchema,
  /** params of the op, by name, and cookie refs: a lookup is sent with whatever session the op's own request gets */
  slots: z
    .array(
      SlotFields.refine(
        (s) =>
          (s.param !== undefined) !== (s.ref !== undefined) && (s.ref === undefined || s.ref.startsWith("cookie:")),
        "a lookup's slot is a param or a cookie: ref",
      ).refine(...omitRule),
    )
    .default([]),
});

export const SlotSchema = SlotFields.extend({
  /**
   * a value the page makes for each request (an idempotency key from crypto.randomUUID()): a new one
   * per call, the same on that call's retries, derived from the caller's idempotency key when given
   */
  gen: z.literal("uuid").optional(),
  /** a value an earlier request looks up (a slug's id): sent first at tiers 1 and 2, its answer read at `path` */
  from: LookupSchema.optional(),
  /** with `from`: where the lookup's JSON answer holds the value (`product.id`) */
  path: z.string().min(1).optional(),
})
  .refine(
    (s) => [s.param, s.ref, s.gen, s.from].filter((x) => x !== undefined).length === 1,
    "a slot needs exactly one of param, ref or gen, or from for a derived slot",
  )
  .refine((s) => s.gen === undefined || s.template === undefined, "a gen slot fills its whole leaf: no template")
  .refine((s) => (s.from === undefined) === (s.path === undefined), "a derived slot has both from and path")
  .refine(
    (s) => s.from === undefined || (s.template === undefined && s.transform === undefined && s.escape === undefined),
    "a derived slot fills its whole leaf: no template, transform or escape",
  )
  .refine(...omitRule);

export const VolatileSchema = z.object({
  at: z.array(Step).min(1),
  shape: z.object({
    charset: z.enum(["digits", "hex", "base64url", "base64"]),
    length: z.number().int().positive(),
  }),
  /** stable string found near the token in the site's JS (operationName or neighboring path segment) */
  anchor: z.string(),
});

export const TriggerStepSchema = z.object({
  action: z.enum(["click", "fill", "press", "wait", "goto", "file"]),
  selector: z.string().optional(),
  value: z.string().optional(),
  state: z.enum(["attached", "visible", "hidden", "detached"]).optional(),
  ms: z.number().optional(),
});

/** A confirm() a write's learning accepted: the step it came at (-1: before the first) and its digest (confirm.ts). */
export const ConfirmSchema = z.object({
  step: z.number().int().min(-1),
  digest: z.string().regex(/^[0-9a-f]{64}$/, "digest must be 64 lowercase hex characters"),
});

/** Stable request identity only. Never a queryId/doc_id/hash. */
export const MatchSchema = z.object({
  method: z.string().optional(),
  host: z.string().optional(),
  /** pathname with `*` for any one segment */
  path: z.string().optional(),
  operationName: z.string().optional(),
});

export const TriggerSchema = z.object({
  /** URL template, `{param}` filled from args */
  url: z.string(),
  steps: z.array(TriggerStepSchema).optional(),
  /** neutral page to load first, then soft-navigate to `url` */
  softFrom: z.string().optional(),
  /** a write's confirm() dialogs that a tier-3 run accepts when the page asks them again; any other is dismissed */
  confirms: z.array(ConfirmSchema).optional(),
  /**
   * a write's other unsafe requests its learning saw the trigger send (the cart saved before the
   * order), each by its stable identity: a tier-3 run stops any other. Absent: learned before this.
   */
  companions: z.array(MatchSchema).optional(),
});

function validRegex(p: string): boolean {
  try {
    new RegExp(p);
    return true;
  } catch {
    return false;
  }
}

export const HtmlRecipeSchema = z.object({
  items: z.string(),
  fields: z.record(z.string(), z.string()),
  /** the element a page with no results shows instead of the list; on the page, a call answers [] */
  empty: z.string().optional(),
});

export const RangeSchema = z.object({
  /** the path, in each returned item, of its date (YYYY-MM-DD) */
  field: z.string().min(1),
  /** the params holding the first and last dates kept, inclusive */
  from: z.string().min(1),
  to: z.string().min(1),
});

const FailurePath = z.string().refine((path) => {
  const steps = parsePath(path);
  return steps?.every((step) => !("all" in step));
}, "expected a response path without wildcards");
const FailureValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const FailureCondition = z.discriminatedUnion("op", [
  z.strictObject({ path: FailurePath, op: z.literal("nonNull") }),
  z.strictObject({ path: FailurePath, op: z.literal("eq"), value: FailureValue }),
  z.strictObject({ path: FailurePath, op: z.literal("ne"), value: FailureValue }),
]);

const ResponseFields = z.object({
  /**
   * what an answer looks like, for a program's author: its first record, plain words cut out (`sample.ts`). It
   * describes and decides nothing
   */
  sample: z.unknown().optional(),
  /** "file": the answer is a file's bytes, never read as text (files.ts); reads only */
  format: z.enum(["json", "html", "embedded", "file"]).default("json"),
  /** file: the media types that are the file (`image/*` for any image); without it, anything but HTML and JSON */
  accept: z
    .array(
      z.string().regex(/^(?:\*\/\*|[\w!#$&^.+-]+\/(?:\*|[\w!#$&^.+-]+))$/, "accept takes media types such as image/*"),
    )
    .min(1)
    .optional(),
  /** file: the most it may be, in bytes; the bound on any response body holds as well */
  maxBytes: z.number().int().positive().optional(),
  contentType: z.string().optional(),
  xssiPrefix: z.string().optional(),
  /** Any matching condition in the whole decoded JSON makes the response a failure. */
  failureWhen: z.array(FailureCondition).min(1).optional(),
  extract: z.string().optional(),
  /** paths kept per item; `name=path~regex` keeps what the regex's group 1 finds in a string */
  pick: z
    .array(
      z
        .string()
        .refine(
          (p) => !p.includes("~") || validRegex(p.slice(p.indexOf("~") + 1)),
          "the regex after ~ in pick must be valid",
        ),
    )
    .optional(),
  /** key path -> type, for drift detection */
  shape: z.record(z.string(), z.string()).optional(),
  html: HtmlRecipeSchema.optional(),
  /** capture group 1 is where the JSON starts */
  embedded: z
    .object({ regex: z.string().refine(validRegex, "embedded regex must be a valid regular expression") })
    .optional(),
  /** the path, in each returned item, of the value that identifies it: what `changes` tells items apart by */
  key: z.string().min(1).optional(),
  /**
   * Keep only the items whose `field` date is within the caller's `[from,to]` params, inclusive.
   * A site that answers a wider window than the caller asks for (a page's own calendar) still
   * returns exactly the requested dates.
   */
  range: RangeSchema.optional(),
});

/** What reads an answer's data out of it: a file has none of these. */
const DATA_FIELDS = [
  "xssiPrefix",
  "failureWhen",
  "extract",
  "pick",
  "shape",
  "html",
  "embedded",
  "key",
  "range",
] as const;

export const ResponseSchema = ResponseFields.refine(
  (r) => !r.failureWhen || r.format === "json" || (r.format === "embedded" && r.embedded !== undefined),
  { path: ["failureWhen"], message: "failureWhen requires a json response or an embedded recipe" },
)
  .refine((r) => r.format === "file" || (r.accept === undefined && r.maxBytes === undefined), {
    message: "accept and maxBytes need a file response",
  })
  .refine((r) => r.format !== "file" || DATA_FIELDS.every((k) => r[k] === undefined), {
    message: `a file response is the file alone: it takes no ${DATA_FIELDS.join(", ")}`,
  });

export const ParamSchema = z
  .object({
    name: z.string().min(1),
    type: z.enum(["string", "number", "boolean", "object", "array", "file"]).default("string"),
    required: z.boolean().default(true),
    description: z.string().optional(),
    example: z.unknown().optional(),
    default: z.unknown().optional(),
    /** a regex the whole value must match; a call with an arg that doesn't is `input`, and nothing is sent */
    pattern: z.string().refine(validRegex, "pattern must be a valid regular expression").optional(),
    /** what a valid value looks like, said to the agent when an arg fails `pattern` ("YYYY-MM-DD") */
    hint: z.string().optional(),
    /** the site's whole set of values for it (not just the example's); any other is `input`, and nothing is sent */
    enum: z.array(z.string()).min(1).optional(),
    /** bounds on the value read as a number; a value outside them, or not a number, is `input` */
    min: z.number().optional(),
    max: z.number().optional(),
    /** a file's media types, as its caller supplies them; the input's own type must be one of these */
    accept: z.array(z.string().min(1)).min(1).optional(),
    /** the most this file may be, in bytes */
    maxBytes: z.number().int().positive().optional(),
  })
  .refine((p) => p.min === undefined || p.max === undefined || p.min <= p.max, "a param's min is above its max")
  .refine(
    (p) => p.type === "file" || (p.accept === undefined && p.maxBytes === undefined),
    "accept and maxBytes need a file param",
  )
  .refine(
    (p) => p.type !== "file" || p.required,
    "a file param is required: a call either carries its bytes or does not send it",
  )
  .refine(
    (p) => p.type !== "file" || (p.default === undefined && p.example === undefined),
    "a file param holds no default or example: its bytes come from the caller",
  );

/** A call a human confirmed, and what the site answers it with: data, no data, or a refusal of the args. */
export const CheckSchema = z.object({
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  expect: z.enum(["result", "empty", "input"]),
  /** why this case: which value excludes what ("open=no leaves out the open store in example 1") */
  purpose: z.string().optional(),
});

/** How a read's list continues: the param that takes the next page, and where the answer says what that is. */
export const PagingSchema = z.object({
  /** the param a call sets to get the next page: a cursor, or a page number */
  param: z.string().min(1),
  /**
   * path in the whole answer (before `extract`; for `embedded`, the embedded JSON) to the next page's
   * cursor or number. Without it the pages are numbered and the answer says nothing about the next one.
   * `path~regex` keeps what the regex's group 1 finds in the string there, as in `pick` (a next-page URL's
   * `page`: `meta.next_page~[?&]page=([^&]*)`).
   */
  next: z
    .string()
    .min(1)
    .refine(
      (p) => !p.includes("~") || validRegex(p.slice(p.indexOf("~") + 1)),
      "the regex after ~ in next must be valid",
    )
    .optional(),
  /** path in the whole answer, read as `next` is, to the site's count of the whole list: a call returns it as `total` */
  total: z
    .string()
    .min(1)
    .refine(
      (p) => !p.includes("~") || validRegex(p.slice(p.indexOf("~") + 1)),
      "the regex after ~ in total must be valid",
    )
    .optional(),
});

/** the read's args */
const ReadbackArgs = z.record(z.string(), z.string()).default({});
/** an item of the read's answer (or the answer itself) whose `field` equals `equals`; without it, any data counts */
const ReadbackFind = z.object({ field: z.string().min(1), equals: z.string() }).optional();

/**
 * How a write's call proves it landed: one read of the same site, run once after the write was sent.
 * Every value may hold `{writeParam}`, filled from the write's args. A local spec names the read
 * (`op`); a shared one carries its request (`read`), since an upload holds one op. The outer objects
 * are strict, so neither shape passes for the other.
 */
export const ReadbackSchema = z.union([
  z.strictObject({
    /** a read op of the same site */
    op: z.string().min(1),
    args: ReadbackArgs,
    find: ReadbackFind,
  }),
  z.strictObject({
    /** the read as it was published: `name` is a label, no op the site has to hold */
    // not strict: a field a later client adds to the read is dropped, not a parse failure of the whole site
    read: z.object({
      name: z.string().min(1),
      request: RequestSchema,
      slots: z.array(SlotSchema).default([]),
      volatile: z.array(VolatileSchema).default([]),
      trigger: TriggerSchema,
      match: MatchSchema.default({}),
      response: ResponseSchema.default({ format: "json" }),
      params: z.array(ParamSchema).default([]),
      public: z.array(z.string()).optional(),
      minTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
      learnedLoggedIn: z.boolean().default(false),
      paging: PagingSchema.optional(),
    }),
    args: ReadbackArgs,
    find: ReadbackFind,
  }),
]);

/** A selected result item's field supplies an arg of another operation on this site. */
export const OperationLinkSchema = z.object({
  from: z.string().min(1),
  to: z.object({ op: z.string().min(1), arg: z.string().min(1) }),
  transform: z.string().min(1).optional(),
});

export const OperationSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().optional(),
    request: RequestSchema,
    slots: z.array(SlotSchema).default([]),
    volatile: z.array(VolatileSchema).default([]),
    trigger: TriggerSchema,
    match: MatchSchema.default({}),
    response: ResponseSchema.default({ format: "json" }),
    params: z.array(ParamSchema).default([]),
    readOnly: z.boolean(),
    /**
     * header or field names whose captured value is a public constant, kept literal: a human's call (a
     * web app's shared bearer), or a credential-named value the site ships in its own JS (an API key)
     */
    public: z.array(z.string()).optional(),
    minTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
    learnedLoggedIn: z.boolean().default(false),
    learnedAt: z.string().optional(),
    /** run by `verify` beside the examples; `publish` refuses while one fails */
    checks: z.array(CheckSchema).optional(),
    /** a read's list pages: a call returns the next page's cursor (nextPage), and verify checks page 2 is not page 1 again */
    paging: PagingSchema.optional(),
    /** a write's proof: a read run once after it is sent; finding it makes the call's `write` "applied" */
    readback: ReadbackSchema.optional(),
    links: z.array(OperationLinkSchema).optional(),
    /**
     * Learning could not show these params change the answer: example 2, which gave them other values,
     * was answered with example 1's data. `publish` refuses while it is set; a `verify` clears it when
     * two of its passing cases that differ only in these params answer differently.
     */
    unproven: z.object({ params: z.array(z.string()), reason: z.string() }).optional(),
    /**
     * The registry version this op is (its hash) and the status the registry gave it, set by `pull` and
     * `shareOps`; `review`: why an upload of this install's was held for review, by category (review.ts).
     * This machine's record, like `learnedAt`: never uploaded, hashed or exported.
     */
    version: z.object({ hash: z.string(), status: z.string(), review: z.array(z.string()).optional() }).optional(),
    /**
     * An agent learned this op over MCP (`learn_site`), where page text may have chosen the page. Tiers 1
     * and 2 send it, and follow its redirects, only to https addresses on public hosts, as they do for a
     * spec with `shared`; a heal keeps the mark, and an `add` or `learn` the user runs drops it. This
     * machine's record, like `learnedAt`.
     */
    publicOnly: z.literal(true).optional(),
  })
  .superRefine((op, ctx) => {
    if (op.readOnly && op.params.some((p) => p.type === "file"))
      ctx.addIssue({ code: "custom", message: "a read cannot carry a file param: file params are for writes" });
    if (op.response.format === "file" && !op.readOnly)
      ctx.addIssue({ code: "custom", message: "a write cannot answer with a file: a file response is for reads" });
    if (op.response.format === "file" && op.paging)
      ctx.addIssue({ code: "custom", message: "a file response has no pages: paging is for lists" });
  });

/** The most a budget can say: an hour between requests, and one a second over the hour (store.ts keeps that many sends). */
export const MAX_PACE_INTERVAL_MS = 60 * 60_000;
export const MAX_PER_HOUR = 3600;
/** The most signed-out reads a spec's `pace.burst` lets go at once. */
export const MAX_PACE_BURST = 100;

export const SiteSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i),
  displayName: z.string().optional(),
  baseUrl: z.string(),
  description: z.string().optional(),
  /** cookie names whose presence means logged in (overrides the heuristic) */
  loginCookies: z.array(z.string()).optional(),
  /**
   * Other registrable domains people know the site by (imdb.com for a spec whose requests go to
   * media-imdb.com): a search by one finds the site. A search key only, never a host an op may call, a
   * cookie's site or a session's (vet.ts `aliasProblems`).
   */
  aliases: z.array(z.string()).optional(),
  /**
   * The site's request budget, over the default pacing: a longer gap between sends, and a cap on
   * requests an hour. A call that would exceed it answers `rate` without sending. API_ANYTHING_PACE overrides it.
   * `burst`: how many signed-out reads may go at once before the default pacing spaces them, where the site is
   * known to take more than the default (a public API); none go at once under a gap or a cap.
   */
  pace: z
    .object({
      minIntervalMs: z.number().int().positive().max(MAX_PACE_INTERVAL_MS).optional(),
      perHour: z.number().int().positive().max(MAX_PER_HOUR).optional(),
      burst: z.number().int().positive().max(MAX_PACE_BURST).optional(),
    })
    .optional(),
  operations: z.array(OperationSchema).default([]),
  /**
   * Where `pull` fetched this spec from. A spec that carries it is someone else's wherever it is
   * saved now (a heal writes a user copy): it is checked against the shared rules on every load,
   * and its heals do not rescan. `by` says no human ran the pull: an agent did, or the background
   * upgrade of a bundled site.
   */
  shared: z.object({ from: z.string(), sha256: z.string(), by: z.enum(["agent", "upgrade"]).optional() }).optional(),
});

export type Request = z.infer<typeof RequestSchema>;
export type Slot = z.infer<typeof SlotSchema>;
export type Lookup = z.infer<typeof LookupSchema>;
export type Volatile = z.infer<typeof VolatileSchema>;
export type Trigger = z.infer<typeof TriggerSchema>;
export type Confirm = z.infer<typeof ConfirmSchema>;
export type Match = z.infer<typeof MatchSchema>;
export type ResponseSpec = z.infer<typeof ResponseSchema>;
export type Param = z.infer<typeof ParamSchema>;
export type Check = z.infer<typeof CheckSchema>;
export type Paging = z.infer<typeof PagingSchema>;
export type Readback = z.infer<typeof ReadbackSchema>;
export type ReadbackRef = Extract<Readback, { op: string }>;
export type ReadbackRead = Extract<Readback, { read: unknown }>["read"];
export type Operation = z.infer<typeof OperationSchema>;
export type OperationLink = z.infer<typeof OperationLinkSchema>;
export type Site = z.infer<typeof SiteSchema>;

/** The name a readback's read goes by: the op it names, or the label of the one it carries. */
export const readbackName = (rb: Readback) => ("op" in rb ? rb.op : rb.read.name);

export function parseSite(input: unknown): Site {
  // zod would generate and compile a parser per object schema first: half the cost of the one spec a CLI
  // call reads, and no gain over a server's whole catalog
  const r = SiteSchema.safeParse(input, { jitless: true });
  if (!r.success) throw new Error(`invalid site spec:\n${z.prettifyError(r.error)}`);
  return r.data;
}
