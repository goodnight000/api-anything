import { type Operation, parseSite } from "../../src/spec.js";
import { saveSite } from "../../src/store.js";

/** The fixture's flights as a JSON read, an html read and an embedded read, at `minTier`. */
export function saveFlights(name: string, base: string, minTier: 1 | 2 | 3 = 1, over: Partial<Operation> = {}): void {
  const op = (opName: string, url: string, path: string, response: Record<string, unknown>) => ({
    name: opName,
    readOnly: true,
    minTier,
    request: { method: "GET", url: `${base}${url}?q=AMS`, headers: {} },
    slots: [{ param: "q", at: ["query:q"] }],
    params: [{ name: "q", example: "BER" }],
    trigger: { url: `${base}/eu/flights?q={q}` },
    match: { method: "GET", path },
    response,
    ...over,
  });
  saveSite(
    parseSite({
      name,
      baseUrl: base,
      operations: [
        op("api", "/api/eu/flights", "/api/eu/flights", { extract: "flights" }),
        op("page", "/eu/flights", "/eu/flights", {
          format: "html",
          html: { items: "ul.flights li.f", fields: { to: ".to", price: ".price" } },
        }),
        op("state", "/eu/flights", "/eu/flights", {
          format: "embedded",
          embedded: { regex: "window.DATA = (\\{)" },
          extract: "flights",
        }),
      ],
    }),
  );
}
