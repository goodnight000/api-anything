import assert from "node:assert/strict";
import { type AddressInfo, createServer } from "node:net";
import { after, test } from "node:test";
import { siteFetch } from "../src/proxy.js";
import { startProxy } from "./fixture/proxy.js";

test("an https site is reached through the proxy by a CONNECT tunnel, with its credentials, and TLS runs inside it", async () => {
  const proxy = await startProxy({ user: "us er", pass: "pa:ss" });
  const received: Buffer[] = [];
  // no certificate needed: the first bytes that reach the site say what the tunnel carries
  const site = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (bytes) => {
      received.push(bytes as Buffer);
      socket.destroy();
    });
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  process.env.API_ANYTHING_PROXY = proxy.url.replace("//", "//us%20er:pa%3Ass@");
  process.env.API_ANYTHING_NO_PROXY = "<-loopback>";
  after(async () => {
    delete process.env.API_ANYTHING_PROXY;
    delete process.env.API_ANYTHING_NO_PROXY;
    site.close();
    await proxy.close();
  });
  const target = `127.0.0.1:${(site.address() as AddressInfo).port}`;
  await assert.rejects(siteFetch(`https://${target}/x`), /fetch failed through the proxy/);
  assert.deepEqual(proxy.seen, [{ method: "CONNECT", target, authorized: true }]);
  assert.deepEqual([...received[0]!.subarray(0, 2)], [0x16, 0x03], "a TLS handshake record");
});
