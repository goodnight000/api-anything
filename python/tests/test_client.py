import gc
import json
import os
import re
import socket
import threading
import time
import unittest
import warnings
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple
from unittest import mock

import api_anything
import api_anything.client as client_module
from api_anything import (
    AuthError,
    BadRequest,
    Blocked,
    CallError,
    Client,
    Drift,
    Duplicate,
    InputError,
    NotFound,
    OperationError,
    Pending,
    RateLimited,
    Refused,
    Result,
    ServerUnavailable,
    Unauthorized,
)

from .fake_server import TOKEN
from .support import Isolated, WithFake


class TokenAndUrl(Isolated):
    def test_defaults(self) -> None:
        self.assertEqual(Client().base_url, "http://127.0.0.1:8787")
        os.environ["API_ANYTHING_URL"] = "http://127.0.0.1:9999/"
        self.assertEqual(Client().base_url, "http://127.0.0.1:9999")
        self.assertEqual(Client("http://localhost:1").base_url, "http://localhost:1")

    def test_token_precedence(self) -> None:
        self.assertIsNone(api_anything.default_token())
        with open(os.path.join(self.home, "serve-token"), "w") as f:
            f.write("from-file\n")
        self.assertEqual(api_anything.default_token(), "from-file")
        os.environ["API_ANYTHING_TOKEN"] = "from-env"
        self.assertEqual(api_anything.default_token(), "from-env")
        self.assertEqual(Client(token="explicit")._auth_token(), "explicit")

    def test_version_matches_pyproject(self) -> None:
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "..", "pyproject.toml"), encoding="utf-8") as f:
            version = re.search(r'^version = "([^"]+)"', f.read(), re.M)
        assert version is not None
        self.assertEqual(api_anything.__version__, version.group(1))


class Transport(WithFake):
    def client(self, **kw: object) -> Client:
        return Client(self.fake.url, token=TOKEN, **kw)  # type: ignore[arg-type]

    def test_health_needs_no_token(self) -> None:
        self.assertEqual(Client(self.fake.url).health(), {"ok": True, "version": "0.4.0"})
        self.assertNotIn("authorization", self.fake.last["headers"])

    def test_health_sends_no_token(self) -> None:
        # whoever answers the health check has shown nothing: it gets no token the client holds
        with open(os.path.join(self.home, "serve-token"), "w") as f:
            f.write(TOKEN)
        self.assertEqual(Client(self.fake.url).health()["ok"], True)
        self.assertNotIn("authorization", self.fake.last["headers"])
        os.environ["API_ANYTHING_TOKEN"] = "from-env"
        Client(self.fake.url).health()
        self.assertNotIn("authorization", self.fake.last["headers"])
        self.client().health()
        self.assertNotIn("authorization", self.fake.last["headers"])

    def test_bearer_token_from_the_file(self) -> None:
        with open(os.path.join(self.home, "serve-token"), "w") as f:
            f.write(TOKEN)
        Client(self.fake.url).sites()
        self.assertEqual(self.fake.last["headers"]["authorization"], f"Bearer {TOKEN}")
        self.assertTrue(self.fake.last["headers"]["user-agent"].startswith("api-anything-python/"))

    def test_wrong_token(self) -> None:
        with self.assertRaises(Unauthorized) as e:
            Client(self.fake.url, token="wrong").sites()
        self.assertEqual(e.exception.status, 401)
        self.assertIn("API_ANYTHING_TOKEN", str(e.exception))

    def test_no_server(self) -> None:
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        with self.assertRaises(ServerUnavailable) as e:
            Client(f"http://127.0.0.1:{port}", token=TOKEN).health()
        self.assertIn("api-anything serve", str(e.exception))

    def test_sites_operations_find(self) -> None:
        c = self.client()
        self.assertEqual([s["name"] for s in c.sites()], ["hacker-news", "forum"])
        ops = c.operations("hacker-news")
        self.assertEqual([o["name"] for o in ops["operations"]], ["frontPage", "search"])
        with self.assertRaises(NotFound):
            c.operations("a/b")
        self.assertEqual(self.fake.last["path"], "/v1/sites/a%2Fb")
        self.assertEqual(c.find("hn stories")["q"], "hn stories")
        self.assertEqual(self.fake.last["query"], {"q": "hn stories"})

    def test_call_fields_string_drops_spaces_around_commas(self) -> None:
        self.client().call("hacker-news", "frontPage", fields=" title, points,")
        self.assertEqual(self.fake.last["body"], {"view": {"fields": ["title", "points"]}})

    def test_call_body(self) -> None:
        r = self.client().call(
            "hacker-news",
            "search",
            {"query": "sqlite"},
            fields="title,points",
            max_chars=500,
            max_tier=2,
            max_age=timedelta(minutes=2),
            changes=True,
            changes_only=True,
            watch="nightly",
        )
        self.assertEqual(self.fake.last["path"], "/v1/call/hacker-news/search")
        self.assertEqual(
            self.fake.last["body"],
            {
                "args": {"query": "sqlite"},
                "view": {"fields": ["title", "points"], "maxChars": 500},
                "maxTier": 2,
                "maxAgeMs": 120000,
                "changes": True,
                "changesOnly": True,
                "watch": "nightly",
            },
        )
        self.assertIsInstance(r, Result)
        self.assertTrue(r.ok)
        self.assertEqual(r.klass, "ok")
        self.assertEqual(r["class"], "ok")
        self.assertEqual(r.tier, 1)
        self.assertEqual(r.data, [{"title": "Hello", "points": 3}])
        self.assertEqual((r.next_page, r.has_more, r.total), (1, True, 61))
        self.assertEqual(r.raw["class"], "ok")
        self.assertIs(r.raise_for_status(), r)
        self.assertEqual(json.loads(json.dumps(r))["class"], "ok")

    def test_call_minimal_body(self) -> None:
        self.client().call("hacker-news", "frontPage", max_age=1.5, fields=["title"])
        self.assertEqual(self.fake.last["body"], {"view": {"fields": ["title"]}, "maxAgeMs": 1500})

    def test_pending_is_followed(self) -> None:
        r = self.client().call("hacker-news", "slow")
        self.assertTrue(r.ok)
        self.assertEqual(r.data, ["done"])
        paths = [q["path"] for q in self.fake.requests]
        self.assertEqual(paths, ["/v1/call/hacker-news/slow", "/v1/jobs/job-1", "/v1/jobs/job-1"])

    def test_pending_without_wait(self) -> None:
        r = self.client().call("hacker-news", "slow", wait=False)
        self.assertTrue(r.pending)
        self.assertEqual(r.job, "job-1")
        with self.assertRaises(Pending) as e:
            r.raise_for_status()
        self.assertEqual(e.exception.job, "job-1")
        self.assertEqual(self.client().job("job-1")["class"], "pending")
        self.assertTrue(self.client().job("job-1").ok)

    def test_pending_until_the_timeout(self) -> None:
        r = self.client(timeout=1).call("hacker-news", "stuck")
        self.assertTrue(r.pending)
        self.assertEqual(r.job, "job-2")
        self.assertGreater(len(self.fake.requests), 1)

    def test_a_busy_server_is_a_rate_answer(self) -> None:
        r = self.client().call("hacker-news", "busy")
        self.assertFalse(r.ok)
        self.assertEqual(r.klass, "rate")
        self.assertEqual(r.retry_after, 2.0)
        with self.assertRaises(RateLimited):
            r.raise_for_status()

    def test_classes_raise_their_exception(self) -> None:
        expected = {
            "auth": AuthError,
            "rate": RateLimited,
            "drift": Drift,
            "blocked": Blocked,
            "input": InputError,
            "error": OperationError,
            "refused": Refused,
            "duplicate": Duplicate,
            "something-new": CallError,
        }
        for klass, kind in expected.items():
            with self.subTest(klass=klass):
                r = self.client().call("forum", f"fail-{klass}")
                self.assertFalse(r.ok)
                self.assertEqual(r.reason, f"{klass} happened")
                with self.assertRaises(kind) as e:
                    r.raise_for_status()
                self.assertIs(type(e.exception), kind)
                self.assertIs(e.exception.result, r)
                self.assertEqual(e.exception.klass, klass)

    def test_rate_and_auth_details(self) -> None:
        r = self.client().call("forum", "fail-rate")
        self.assertEqual(r.retry, "after_wait")
        self.assertEqual(r.retry_after, 1.5)
        with self.assertRaises(RateLimited) as e:
            r.raise_for_status()
        self.assertEqual(e.exception.retry_after, 1.5)
        auth = self.client().call("forum", "fail-auth")
        self.assertEqual(auth.next_call, {"action": "login", "site": "forum"})
        with self.assertRaises(AuthError) as a:
            auth.raise_for_status()
        self.assertEqual(a.exception.next, "api-anything login forum")
        self.assertIn("api-anything login forum", str(a.exception))

    def test_bad_args_are_a_result_bad_body_raises(self) -> None:
        r = self.client().call("forum", "badargs", {"nope": 1})
        self.assertEqual(r.klass, "input")
        with self.assertRaises(InputError):
            r.raise_for_status()
        with self.assertRaises(BadRequest) as e:
            self.client().call("forum", "badbody")
        self.assertEqual(e.exception.status, 400)
        self.assertIn("args must be an object", str(e.exception))

    def test_write_off(self) -> None:
        r = self.client().write("forum", "postComment", {"text": "hi"})
        self.assertEqual((r.klass, r["write"]), ("refused", "not_sent"))
        self.assertEqual(self.fake.last["path"], "/v1/write/forum/postComment")

    def test_batch(self) -> None:
        r = self.client().batch(
            [
                ("hacker-news", "frontPage"),
                ("hacker-news", "search", {"query": "x"}),
                {"site": "forum", "op": "search", "id": "f"},
            ],
            concurrency=2,
        )
        self.assertEqual(
            self.fake.last["body"],
            {
                "calls": [
                    {"site": "hacker-news", "op": "frontPage"},
                    {"site": "hacker-news", "op": "search", "args": {"query": "x"}},
                    {"site": "forum", "op": "search", "id": "f"},
                ],
                "concurrency": 2,
            },
        )
        self.assertTrue(r.ok)
        self.assertEqual([x.data for x in r.results], [None, {"query": "x"}, None])
        self.assertIsInstance(r.results[0], Result)

    def test_result_view(self) -> None:
        r = self.client().result("res-1", offset=200, fields=["a", "b"], max_chars=100)
        self.assertEqual(self.fake.last["path"], "/v1/results/res-1")
        self.assertEqual(self.fake.last["query"], {"offset": "200", "fields": "a,b", "maxChars": "100"})
        self.assertEqual(r.result_id, "res-1")
        self.client().result("res-2")
        self.assertEqual(self.fake.last["query"], {})

    def test_learn(self) -> None:
        r = self.client().learn(trigger="https://example.com/s?q={q}", args={"q": "a"}, pickRequest=2)
        self.assertEqual(
            self.fake.requests[0]["body"],
            {"trigger": "https://example.com/s?q={q}", "args": {"q": "a"}, "pickRequest": 2},
        )
        self.assertTrue(r.ok)
        self.assertEqual(r["site"], "example")


class Writes(WithFake):
    allow_writes = True

    def test_write_body(self) -> None:
        c = Client(self.fake.url, token=TOKEN)
        r = c.write("forum", "postComment", {"text": "hi"}, again=True, idempotency_key="k1")
        self.assertEqual(self.fake.last["body"], {"args": {"text": "hi"}, "again": True, "idempotencyKey": "k1"})
        self.assertEqual(r["write"], "applied")


class _KeepAliveServer:
    """HTTP/1.1 on a raw socket, each connection kept open. `drop_after`: the first connection answers that
    many requests, then reads the next one and closes without an answer, as a server that timed the idle
    socket out just as the request arrived. `close_after_answer`: every answer is followed by a close.
    `two_writes`: the head and the body of an answer go out in two writes, with Nagle's algorithm on."""

    def __init__(
        self, drop_after: Optional[int] = None, close_after_answer: bool = False, two_writes: bool = False
    ) -> None:
        self.drop_after = drop_after
        self.close_after_answer = close_after_answer
        self.two_writes = two_writes
        self.connections = 0
        self.requests: List[Tuple[int, str, str, Dict[str, str]]] = []
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        threading.Thread(target=self._accept, daemon=True).start()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.sock.getsockname()[1]}"

    def stop(self) -> None:
        self.sock.close()

    def _accept(self) -> None:
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            self.connections += 1
            threading.Thread(target=self._serve, args=(conn, self.connections), daemon=True).start()

    def _serve(self, conn: socket.socket, index: int) -> None:
        reader = conn.makefile("rb")
        answered = 0
        try:
            while True:
                line = reader.readline()
                if not line:
                    return
                method, path, _ = line.decode().split(" ", 2)
                headers: Dict[str, str] = {}
                while True:
                    header = reader.readline()
                    if header in (b"\r\n", b"\n", b""):
                        break
                    name, value = header.decode().split(":", 1)
                    headers[name.strip().lower()] = value.strip()
                length = int(headers.get("content-length", "0"))
                if length:
                    reader.read(length)
                self.requests.append((index, method, path, headers))
                if index == 1 and self.drop_after is not None and answered >= self.drop_after:
                    return
                answered += 1
                body = json.dumps({"ok": True, "class": "ok", "tier": 1, "data": len(self.requests)}).encode()
                head = f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n"
                if self.two_writes:
                    conn.sendall(head.encode())
                    conn.sendall(body)
                else:
                    conn.sendall(head.encode() + body)
                if self.close_after_answer:
                    return
        finally:
            reader.close()
            try:
                conn.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            conn.close()


class KeepAlive(Isolated):
    def server(self, **kw: Any) -> _KeepAliveServer:
        s = _KeepAliveServer(**kw)
        self.addCleanup(s.stop)
        return s

    def client(self, s: _KeepAliveServer) -> Client:
        c = Client(s.url, token=TOKEN, timeout=5)
        self.addCleanup(c.close)
        return c

    def test_calls_share_one_connection(self) -> None:
        s = self.server()
        c = self.client(s)
        for _ in range(5):
            self.assertTrue(c.call("forum", "search").ok)
        c.sites()
        self.assertEqual((s.connections, len(s.requests)), (1, 6))
        self.assertTrue(all(h["authorization"] == f"Bearer {TOKEN}" for _, _, _, h in s.requests))

    def test_close_closes_the_connection_and_the_client_still_works(self) -> None:
        s = self.server()
        c = self.client(s)
        c.call("forum", "search")
        c.close()
        self.assertEqual(set(c._owned), set())
        self.assertTrue(c.call("forum", "search").ok)
        self.assertEqual(s.connections, 2)

    def test_each_thread_has_its_own_connection(self) -> None:
        s = self.server()
        c = self.client(s)
        c.sites()
        done: List[bool] = []
        t = threading.Thread(target=lambda: done.append(c.call("forum", "search").ok))
        t.start()
        t.join()
        c.sites()
        self.assertEqual(done, [True])
        self.assertEqual(s.connections, 2)
        self.assertEqual([i for i, _, _, _ in s.requests], [1, 2, 1])

    def test_exited_thread_connections_are_released_without_closing_client(self) -> None:
        s = self.server()
        c = self.client(s)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", ResourceWarning)
            for _ in range(12):
                ok: List[bool] = []
                t = threading.Thread(target=lambda out=ok: out.append(c.call("forum", "search").ok))
                t.start()
                t.join()
                self.assertEqual(ok, [True])
            gc.collect()
        self.assertEqual(len(c._owned), 0)
        self.assertEqual([w for w in caught if issubclass(w.category, ResourceWarning)], [])

    def test_a_get_on_a_socket_closed_under_it_is_sent_once_more_on_a_new_one(self) -> None:
        s = self.server(drop_after=1)
        c = self.client(s)
        c.sites()
        self.assertEqual(c.sites(), {"ok": True, "class": "ok", "tier": 1, "data": 3})
        sent = [(i, m, p) for i, m, p, _ in s.requests]
        self.assertEqual(sent, [(1, "GET", "/v1/sites"), (1, "GET", "/v1/sites"), (2, "GET", "/v1/sites")])
        self.assertEqual(s.connections, 2)

    def test_a_post_on_a_socket_closed_under_it_is_never_sent_again(self) -> None:
        s = self.server(drop_after=1)
        c = self.client(s)
        c.call("forum", "postComment")
        with self.assertRaises(ServerUnavailable) as e:
            c.call("forum", "postComment")
        self.assertIn("dropped the connection", str(e.exception))
        self.assertEqual([(i, m) for i, m, _, _ in s.requests], [(1, "POST"), (1, "POST")])
        self.assertEqual(s.connections, 1)
        # the next call opens a new connection
        self.assertTrue(c.call("forum", "postComment").ok)
        self.assertEqual(s.connections, 2)

    def test_a_socket_the_server_closed_while_idle_is_not_reused(self) -> None:
        s = self.server(close_after_answer=True)
        c = self.client(s)
        for _ in range(3):
            self.assertTrue(c.call("forum", "postComment").ok)
            time.sleep(0.2)  # the server's close reaches the client
        self.assertEqual((s.connections, len(s.requests)), (3, 3))

    def test_a_socket_idle_past_the_server_timeout_is_not_reused(self) -> None:
        s = self.server()
        c = self.client(s)
        with mock.patch.object(client_module, "_REUSE_IDLE_S", -1.0):
            for _ in range(3):
                c.call("forum", "search")
        self.assertEqual(s.connections, 3)

    @unittest.skipUnless(hasattr(socket, "TCP_QUICKACK"), "quick ACKs are Linux's")
    def test_a_server_with_nagle_on_does_not_stall_each_call(self) -> None:
        s = self.server(two_writes=True)
        c = self.client(s)
        c.call("forum", "search")
        started = time.monotonic()
        for _ in range(20):
            c.call("forum", "search")
        # a delayed ACK on each answer would be 20 x 40 ms
        self.assertLess(time.monotonic() - started, 0.4)
        self.assertEqual(s.connections, 1)

    def test_a_new_base_url_gets_a_new_connection(self) -> None:
        a, b = self.server(), self.server()
        c = self.client(a)
        c.sites()
        c.base_url = b.url
        c.sites()
        self.assertEqual((a.connections, b.connections, len(b.requests)), (1, 1, 1))


class TokenFile(WithFake):
    def write_token(self, token: str) -> None:
        with open(os.path.join(self.home, "serve-token"), "w", encoding="utf-8") as f:
            f.write(token + "\n")

    def test_a_rotated_token_file_is_read_at_once_and_an_unchanged_one_is_not_read_again(self) -> None:
        self.write_token(TOKEN)
        c = Client(self.fake.url)
        c.sites()
        self.assertEqual(self.fake.last["headers"]["authorization"], f"Bearer {TOKEN}")
        with mock.patch.object(client_module, "open", create=True, side_effect=AssertionError("read again")):
            c.sites()
        self.write_token("rotated-token")
        with self.assertRaises(Unauthorized):
            c.sites()
        self.assertEqual(self.fake.last["headers"]["authorization"], "Bearer rotated-token")
        os.remove(os.path.join(self.home, "serve-token"))
        with self.assertRaises(Unauthorized):
            c.sites()
        self.assertNotIn("authorization", self.fake.last["headers"])

    def test_the_environment_wins_over_the_file(self) -> None:
        self.write_token("from-file")
        os.environ["API_ANYTHING_TOKEN"] = TOKEN
        Client(self.fake.url).sites()
        self.assertEqual(self.fake.last["headers"]["authorization"], f"Bearer {TOKEN}")

class BrokenAnswers(Isolated):
    """A server that goes away mid-answer, or does not speak HTTP, is still an ApiAnythingError."""

    CUT = b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{\"ok\":"
    CUT_ERROR = b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 100\r\n\r\n{\"ok\":"
    NOT_HTTP = b"SSH-2.0-OpenSSH_9.6\r\n"

    def server(self, answer: bytes) -> str:
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sock.listen(8)
        self.addCleanup(sock.close)

        def serve() -> None:
            while True:
                try:
                    conn, _ = sock.accept()
                except OSError:
                    return
                with conn:
                    conn.recv(65536)
                    conn.sendall(answer)

        threading.Thread(target=serve, daemon=True).start()
        return f"http://127.0.0.1:{sock.getsockname()[1]}"

    def check(self, client: Client) -> None:
        with self.assertRaises(ServerUnavailable) as e:
            client.sites()
        self.assertIn("sent a broken answer", str(e.exception))

    def test_on_a_kept_connection(self) -> None:
        for answer in (self.CUT, self.NOT_HTTP):
            with self.subTest(answer=answer):
                client = Client(self.server(answer), token=TOKEN, timeout=5)
                self.addCleanup(client.close)
                self.check(client)
                self.assertEqual(set(client._owned), set())

    def test_through_a_proxy(self) -> None:
        for answer in (self.CUT, self.CUT_ERROR, self.NOT_HTTP):
            with self.subTest(answer=answer):
                with mock.patch.dict(os.environ, {"http_proxy": self.server(answer), "no_proxy": ""}):
                    client = Client("http://api-anything.test", token=TOKEN, timeout=5)
                    self.check(client)


class NoRedirects(Isolated):
    def test_a_redirect_is_not_followed(self) -> None:
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        seen = []

        class Redirect(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                seen.append(self.path)
                self.send_response(302)
                self.send_header("location", "/elsewhere")
                self.send_header("content-length", "0")
                self.end_headers()

            def log_message(self, *a: object) -> None:
                pass

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        with self.assertRaises(api_anything.HTTPError) as e:
            Client(f"http://127.0.0.1:{httpd.server_address[1]}", token=TOKEN).sites()
        self.assertEqual(e.exception.status, 302)
        self.assertEqual(seen, ["/v1/sites"])


if __name__ == "__main__":
    unittest.main()
