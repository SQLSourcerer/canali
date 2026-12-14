import assert from "node:assert/strict";
import test from "node:test";
import gateway from "../ftc-gateway.js";

const env = { FTC_USERNAME: "example", FTC_TOKEN: "example-token" };
const request = (path: string, init?: RequestInit) =>
  new Request(`https://canali.example/api/ftc${path}`, init);

test("streams FIRST data and reuses the same cache entry for equivalent requests", async (t) => {
  const entries = new Map<string, Response>();
  const cache = {
    match: async (key: Request) => entries.get(key.url)?.clone(),
    put: async (key: Request, value: Response) => { entries.set(key.url, value); },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://ftc-api.firstinspires.org/v2.0/2025/teams?eventCode=USPAHAQ1");
    assert.deepEqual(options.headers, {
      Accept: "application/json",
      Authorization: `Basic ${btoa("example:example-token")}`,
    });
    assert.equal(options.redirect, "manual");
    return Response.json({ teams: [] }, { headers: { "Set-Cookie": "example=secret" } });
  });
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: cache } });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) };

  const first = await gateway.fetch(request("/2025/teams?page=1&eventCode=USPAHAQ1", {
    headers: { Authorization: "Bearer visitor", Cookie: "session=example" },
  }), env, ctx);
  assert.equal(first.headers.get("Set-Cookie"), null);
  assert.equal(first.headers.get("Cache-Control"), "public, max-age=30");
  assert.deepEqual(await first.json(), { teams: [] });
  await Promise.all(pending);
  const second = await gateway.fetch(request("/2025/teams?eventCode=USPAHAQ1"), env, ctx);
  assert.deepEqual(await second.json(), { teams: [] });
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});

test("rejects unsupported requests before reaching FIRST", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const ctx = { waitUntil: () => {} };
  for (const path of [
    "/2025/awards/USPAHAQ1",
    "/2025/teams",
    "/2025/teams?eventCode=USPAHAQ1&eventCode=USPAHAQ1",
    "/2025/events?url=https://example.com",
    "/2025/scores/USPAHAQ1/practice",
  ]) {
    assert.equal((await gateway.fetch(request(path), env, ctx)).status, 404);
  }
  assert.equal((await gateway.fetch(request("/2025/events", { method: "POST" }), env, ctx)).status, 405);
  assert.equal((await gateway.fetch(request("/2025/events"), {}, ctx)).status, 503);
  assert.equal(fetch.mock.callCount(), 0);
});

test("preserves FIRST retry hints and rejects redirects", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    new Response("upstream details", { status: 429, headers: { "Retry-After": "60" } }),
  );
  const ctx = { waitUntil: () => assert.fail("error responses must not be cached") };
  const target = request("/2025/schedule/USPAHAQ1/qual/hybrid");
  const busy = await gateway.fetch(target, env, ctx);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("Retry-After"), "60");
  assert.equal(busy.headers.get("Cache-Control"), "no-store");
  assert.doesNotMatch(await busy.text(), /upstream details/);

  fetch.mock.mockImplementationOnce(async () => Response.redirect("https://example.com"));
  assert.equal((await gateway.fetch(target, env, ctx)).status, 502);
});
