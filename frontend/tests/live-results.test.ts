import assert from "node:assert/strict";
import test from "node:test";
import { publishQualifications } from "../ftc-poller.js";
import { liveQualifications, qualificationRefreshDelay } from "../src/live-results.ts";

const event = "2025/USPAHAQ1";
const origin = "https://matches.example";

function row(matchNumber: number, red: number | null) {
  return {
    matchNumber,
    tournamentLevel: "QUALIFICATION",
    scoreRedFinal: red,
    scoreBlueFinal: red === null ? null : 80,
    teams: [],
  };
}

function storage() {
  const objects = new Map();
  const writes: string[] = [];
  const requests: string[] = [];
  const bucket = {
    async get(key: string) {
      const object = objects.get(key);
      return object ? {
        ...object,
        text: async () => object.body,
        json: async () => JSON.parse(object.body),
      } : null;
    },
    async list({ prefix }: { prefix: string }) {
      return {
        objects: [...objects.values()].filter(({ key }) =>
          key.startsWith(prefix) && !key.slice(prefix.length).includes("/")),
        truncated: false,
      };
    },
    async put(key: string, body: string, options: {
      onlyIf: { etagDoesNotMatch?: string; etagMatches?: string };
      httpMetadata: { cacheControl: string };
      customMetadata?: object;
    }) {
      const existing = objects.get(key);
      if (options.onlyIf.etagDoesNotMatch === "*" && existing) return null;
      if (options.onlyIf.etagMatches && options.onlyIf.etagMatches !== existing?.etag) return null;
      writes.push(key);
      const object = { key, body, etag: String(writes.length), ...options };
      objects.set(key, object);
      return object;
    },
  };
  const fetcher: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname.slice(1);
    requests.push(path);
    const object = objects.get(path);
    return object ? new Response(object.body) : new Response(null, { status: 404 });
  };
  return { bucket, objects, writes, requests, fetcher };
}

test("browser discovers first results across a gap and applies revisions and withdrawals", async () => {
  const { bucket, objects, writes, requests, fetcher } = storage();
  const publish = (...schedule: ReturnType<typeof row>[]) =>
    publishQualifications(bucket, event, async () => ({ schedule }));
  const refresh = liveQualifications(origin, 2025, "USPAHAQ1", fetcher);
  assert.equal(await refresh(), null);

  await publish(row(1, null), row(2, 100), row(3, null));
  assert.deepEqual((await refresh())?.matches.map((match) => match.matchNumber), [2]);
  assert.deepEqual(JSON.parse(objects.get(`${event}/manifest.json`).body), {
    matches: [1, 2, 3], available: [2], corrections: {},
  });
  assert.match(objects.get(`${event}/qual/2.json`).httpMetadata.cacheControl, /immutable/);

  const firstPublication = writes.length;
  await publish(row(1, null), row(2, 100), row(3, null));
  assert.equal(writes.length, firstPublication);
  await publish(row(1, 110), row(2, 120), row(3, null));
  assert.match(writes.at(-2)!, /qual\/revisions\/2-[a-f0-9]{64}\.json$/);
  assert.equal(writes.at(-1), `${event}/manifest.json`);
  assert.equal(JSON.parse(objects.get(`${event}/qual/2.json`).body).scoreRedFinal, 100);
  requests.length = 0;
  assert.deepEqual((await refresh())?.matches.map((match) => match.scoreRedFinal), [110, 120]);
  assert.ok(!requests.includes(`${event}/qual/2.json`));

  await publish(row(1, 110), row(2, null), row(3, 130));
  assert.deepEqual((await refresh())?.matches.map((match) => match.matchNumber), [1, 3]);
  const lateVisitor = liveQualifications(origin, 2025, "USPAHAQ1", fetcher);
  assert.deepEqual(await lateVisitor(), await refresh());

  await publish(row(1, 110), row(2, 100), row(3, 130));
  assert.deepEqual((await refresh())?.matches.map((match) => match.scoreRedFinal), [110, 100, 130]);
  assert.deepEqual(JSON.parse(objects.get(`${event}/manifest.json`).body).corrections, {});
});

test("malformed and missing upstream responses preserve the previous publication", async () => {
  const { bucket, writes } = storage();
  await publishQualifications(bucket, event, async () => ({ schedule: [row(1, 90)] }));
  const before = writes.length;
  await publishQualifications(bucket, event, async () => null);
  await assert.rejects(publishQualifications(bucket, event, async () =>
    ({ schedule: [row(1, 110), row(1, null)] })), /invalid qualification match/);
  assert.equal(writes.length, before);
});

test("a temporarily missing correction is retried without accepting the original as current", async () => {
  const { bucket, objects, fetcher } = storage();
  const publish = (red: number) =>
    publishQualifications(bucket, event, async () => ({ schedule: [row(1, red)] }));
  const refresh = liveQualifications(origin, 2025, "USPAHAQ1", fetcher);
  await publish(100);
  assert.equal((await refresh())?.matches[0].scoreRedFinal, 100);
  await publish(120);
  const key = [...objects.keys()].find((key) => key.includes("/revisions/"))!;
  const revision = objects.get(key);
  objects.delete(key);
  await assert.rejects(refresh(), /Could not read qualification match 1/);
  objects.set(key, revision);
  assert.equal((await refresh())?.matches[0].scoreRedFinal, 120);
});

test("the first manifest reuses already published match and revision files", async () => {
  const { bucket, objects, writes, fetcher } = storage();
  const publish = (red: number) =>
    publishQualifications(bucket, event, async () => ({ schedule: [row(1, red)] }));
  await publish(100);
  await publish(120);
  const manifest = `${event}/manifest.json`;
  objects.delete(manifest);
  writes.length = 0;

  await publish(120);
  assert.deepEqual(writes, [manifest]);
  const refresh = liveQualifications(origin, 2025, "USPAHAQ1", fetcher);
  assert.equal((await refresh())?.matches[0].scoreRedFinal, 120);
});

test("polling fetches only the manifest until a result is available", async () => {
  const { bucket, requests, fetcher } = storage();
  const schedule = Array.from({ length: 8 }, (_, i) => row(i + 1, null));
  const publish = () => publishQualifications(bucket, event, async () => ({ schedule }));
  const refresh = liveQualifications(origin, 2025, "USPAHAQ1", fetcher);
  await publish();
  const initial = await refresh();
  assert.deepEqual(requests, [`${event}/manifest.json`]);
  assert.equal(initial?.complete, false);

  async function check(expected: number[]) {
    requests.length = 0;
    const current = await refresh();
    assert.deepEqual(requests, [
      `${event}/manifest.json`,
      ...expected.map((number) => `${event}/qual/${number}.json`),
    ]);
    return current;
  }

  assert.equal((await check([]))?.revision, initial?.revision);
  assert.deepEqual(await check([]), initial);
  schedule[4] = row(5, 110);
  await publish();
  const updated = await check([5]);
  assert.notEqual(updated?.revision, initial?.revision);
  assert.deepEqual(updated?.matches.map(({ matchNumber }) => matchNumber), [5]);
  assert.deepEqual(await check([]), updated);
});

test("quiet qualification polling backs off and completed events check corrections less often", () => {
  assert.deepEqual([0, 1, 2, 3, 10].map((quiet) => qualificationRefreshDelay(quiet, false)),
    [60_000, 60_000, 120_000, 240_000, 240_000]);
  assert.equal(qualificationRefreshDelay(0, true), 300_000);
});
