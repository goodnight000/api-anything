/**
 * The parts of undici a site request uses. Its index.js also loads WebSocket, EventSource, the caches and
 * the mocks: 67 more files, and most of what a short call spent on it. These paths are undici's own layout,
 * not its public API, so package.json pins its exact version. CommonJS, as undici is, so Node loads each
 * part directly and a bundler can still follow it.
 */
type Undici = typeof import("undici");

const undici = {
  Agent: require("undici/lib/dispatcher/agent.js") as Undici["Agent"],
  decompress: require("undici/lib/interceptor/decompress.js") as Undici["interceptors"]["decompress"],
  fetch: require("undici/lib/web/fetch/index.js").fetch as Undici["fetch"],
  Headers: require("undici/lib/web/fetch/headers.js").Headers as Undici["Headers"],
  /** Only a proxied request needs it. It opens a tunnel with `connect`, one of the methods index.js adds to every dispatcher. */
  proxyAgent: () => {
    Object.assign(require("undici/lib/dispatcher/dispatcher.js").prototype, require("undici/lib/api/index.js"));
    return require("undici/lib/dispatcher/proxy-agent.js") as Undici["ProxyAgent"];
  },
};

export = undici;
