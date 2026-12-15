import assert from "node:assert/strict";
import test from "node:test";
import poller, { publishStaticResults } from "../ftc-poller.js";
import { liveResults, nextRefresh, refreshDelay } from "../src/live-results.ts";

test("cron makes no upstream calls before, between or after competition windows", async t => {
  const windows: [number, number][] = [[100, 200], [400, 500]];
  const env = {
    CATALOG: { fetch: async () => Response.json({ events: [
      { event_id: "id", code: "USPAHAQ1", poll_windows: windows },
      { event_id: "next", code: "USPAHAQ2", poll_windows: [[600, 700]] },
    ] }) }, FTC_SEASON: "2025", FTC_REGION: "USPA",
    FTC_USERNAME: "test", FTC_TOKEN: "test", CF_ACCOUNT_ID: "a".repeat(32), CF_RESULTS_TOKEN: "test",
  };
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  for (const scheduledTime of [99, 200, 300, 500, 800]) await poller.scheduled({ scheduledTime }, env);
  assert.equal(upstream.mock.callCount(), 0);
  for (const scheduledTime of [100, 199, 400, 499]) await poller.scheduled({ scheduledTime }, env);
  assert.equal(upstream.mock.callCount(), 4);
  await poller.scheduled({ scheduledTime: 600 }, env);
  assert.match(String(upstream.mock.calls[4].arguments[0]), /USPAHAQ2/);
  assert.equal(nextRefresh(windows, 300, 0), 100);
  assert.equal(nextRefresh(windows, 501, 0), null);
});

function match(matchNumber: number, score: number | null) {
  return { matchNumber, scoreRedFinal: score, scoreBlueFinal: score === null ? null : 10,
    tournamentLevel: "QUALIFICATION", teams: [{ teamNumber: 101 }, { teamNumber: 102, surrogate: matchNumber === 2 }], unused: "excluded" };
}

test("static publication replaces the scoreboard and retries failed deployments", async (t) => {
  const path = "/2025/USPAHAQ1/manifest.json";
  const account = "a".repeat(32);
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}/workers`;
  const site = root + "/scripts/canali-results";
  let schedule = [match(2, 90), match(1, null)];
  const feeds = new Map<string, object>();
  let published: string | undefined;
  let pending = "";
  let summary = JSON.stringify({ OLD: { hash: "b".repeat(32), size: 10, played: 1, scheduled: 1 } });
  let indexHash = "";
  let hash = "";
  let size = 0;
  let fail = false;
  let sessions = 0;
  let uploads = 0;
  let reads = 0;
  const assets = new Map<string, string>();
  const serve: typeof fetch = async input => {
    if (new URL(String(input)).pathname === "/2025/index.json") return new Response(summary);
    assert.equal(new URL(String(input)).pathname, path);
    return published ? new Response(published) : new Response(null, { status: 404 });
  };
  const poll = () => publishStaticResults({
    CF_ACCOUNT_ID: account, CF_RESULTS_TOKEN: "deploy", FTC_USERNAME: "test", FTC_TOKEN: "test",
    FTC_SEASON: "2025", RESULTS: { fetch: serve },
  }, "USPAHAQ1", async () => {});
  const refresh = liveResults("https://results.example", 2025, "USPAHAQ1", async input => {
    reads++;
    return serve(input);
  });
  const ok = (result: object) => Response.json({ success: true, result });
  t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    assert.equal(opts.redirect, "manual");
    if (url === "https://ftc-api.firstinspires.org/v2.0/2025/schedule/USPAHAQ1/qual/hybrid") {
      return Response.json({ schedule });
    }
    if (url.startsWith("https://ftc-api.firstinspires.org/v2.0/2025/")) {
      const feed = feeds.get(url.split("/2025/")[1]);
      if (feed instanceof Response) return feed.clone();
      return feed ? Response.json(feed) : new Response(null, { status: 204 });
    }
    const auth = new Headers(opts.headers).get("Authorization");
    if (url === site + "/assets-upload-session") {
      sessions++;
      assert.equal(auth, "Bearer deploy");
      const { manifest } = JSON.parse(String(opts.body));
      assert.equal(manifest["/2025/OLD/manifest.json"].hash, "b".repeat(32));
      indexHash = manifest["/2025/index.json"].hash;
      ({ hash, size } = manifest[path]);
      assert.match(hash, /^[0-9a-f]{32}$/);
      if (assets.has(hash)) {
        pending = assets.get(hash)!;
        return ok({ buckets: [], jwt: "complete" });
      }
      return ok({ buckets: [[hash, indexHash]], jwt: "upload" });
    }
    assert.ok(opts.body instanceof FormData);
    if (url === root + "/assets/upload?base64=true") {
      uploads++;
      assert.equal(auth, "Bearer upload");
      const file = opts.body.get(hash) as File;
      assert.equal(file.type, "application/json");
      const bytes = Buffer.from(await file.text(), "base64");
      pending = bytes.toString("utf8");
      assert.equal(bytes.length, size);
      assert.ok(!pending.includes("excluded"));
      assets.set(hash, pending);
      const index = opts.body.get(indexHash) as File;
      assets.set(indexHash, Buffer.from(await index.text(), "base64").toString("utf8"));
      return ok({ jwt: "complete" });
    }
    assert.equal(url, site);
    assert.equal(opts.method, "PUT");
    assert.equal(auth, "Bearer deploy");
    const metadata = JSON.parse(String(opts.body.get("metadata")));
    assert.equal(metadata.assets.jwt, "complete");
    assert.match(metadata.assets.config._headers, /Access-Control-Allow-Origin: \*/);
    assert.equal(metadata.main_module, undefined);
    if (fail) return new Response(null, { status: 503 });
    published = pending;
    summary = assets.get(indexHash)!;
    return ok({});
  });

  feeds.set("teams?eventCode=USPAHAQ1&page=1", { teams: [{ teamNumber: 101, nameShort: "Équipe" }], pageTotal: 2 });
  feeds.set("teams?eventCode=USPAHAQ1&page=2", { teams: [{ teamNumber: 102 }], pageTotal: 2 });
  feeds.set("scores/USPAHAQ1/qual", { matchScores: [{ matchNumber: 2, alliances: [] }] });
  await poll();
  const first = await refresh();
  assert.deepEqual(first?.source?.teams, { teams: [{ teamNumber: 101, nameShort: "Équipe" }, { teamNumber: 102 }] });
  assert.deepEqual(first?.source?.scores, { matchScores: [{ matchNumber: 2, alliances: [] }] });
  assert.equal(reads, 1);
  assert.equal(first?.rankingsFinal, false);
  assert.deepEqual(first?.scores.map(m => m.matchNumber), [2]);
  schedule.reverse();
  feeds.set("rankings/USPAHAQ1", {});
  feeds.set("alliances/USPAHAQ1", new Response(null, { status: 404 }));
  feeds.set("alliances/USPAHAQ1/selection", new Response(""));
  await poll();
  schedule = [];
  await poll();
  assert.equal(sessions, 1);
  schedule = [match(1, 40), match(2, 90)];
  await poll();
  assert.equal((await refresh())?.scores.length, 2);
  schedule[1] = match(2, 95);
  fail = true;
  await assert.rejects(poll(), /503/);
  assert.equal((await refresh())?.scores[1].scoreRedFinal, 90);
  fail = false;
  await poll();
  assert.equal(uploads, 3);
  assert.equal((await refresh())?.scores[1].scoreRedFinal, 95);
  schedule = [match(1, null), match(2, 90)];
  await poll();
  assert.deepEqual(await refresh(), first);
  assert.equal(uploads, 3);
  schedule = [match(1, 1), match(1, 2)];
  await assert.rejects(poll(), /Invalid/);
  assert.equal(sessions, 5);

  schedule = [match(1, 40), match(2, 90)];
  const rankings = [
    { rank: 2, teamNumber: 102, matchesPlayed: 1, wins: 0, losses: 1, ties: 0 },
    { rank: 1, teamNumber: 101, matchesPlayed: 1, wins: 1, losses: 0, ties: 0 },
  ];
  feeds.set("rankings/USPAHAQ1", { Rankings: rankings });
  await poll();
  assert.equal((await refresh())?.rankingsFinal, false);
  rankings[1].matchesPlayed = 2;
  await poll();
  const ranked = await refresh();
  assert.equal(ranked?.rankingsFinal, true);
  assert.deepEqual(ranked?.rankings.map(r => r.teamNumber), [101, 102]);

  feeds.set("alliances/USPAHAQ1", { alliances: [
    { number: 1, captain: { teamNumber: 101 }, round1: { teamNumber: 102 }, round2: null },
  ] });
  feeds.set("alliances/USPAHAQ1/selection", { selections: [
    { index: 2, team: 102, result: "accept" }, { index: 0, team: 101, result: "CAPTAIN" },
    { index: 1, team: 103, result: "DECLINE" },
  ] });
  await poll();
  const selected = await refresh();
  assert.deepEqual(selected?.alliances, [{ number: 1, captain: 101, picks: [102] }]);
  assert.deepEqual(selected?.selections.map(s => s.result), ["CAPTAIN", "DECLINE", "ACCEPT"]);
  feeds.set("schedule/USPAHAQ1/playoff/hybrid", new Response(null, { status: 503 }));
  await assert.rejects(poll(), /503/);
  assert.deepEqual(await refresh(), selected);

  const games = [2, 1].map(series => ({
    ...match(1, series === 1 ? 80 : null), series, tournamentLevel: series === 1 ? "PLAYOFF" : "FINAL",
    teams: [{ station: "Blue1", teamNumber: 103 }, { station: "Red1", teamNumber: 101 }],
  }));
  feeds.set("schedule/USPAHAQ1/playoff/hybrid", { schedule: games });
  await poll();
  const playoffs = (await refresh())!.playoffs;
  assert.deepEqual(playoffs.map(g => g.series), [1, 2]);
  assert.deepEqual(playoffs[0].red, [101]);
  assert.deepEqual(playoffs[0].blue, [103]);
  assert.equal(playoffs[1].scoreRedFinal, null);
  const before = sessions;
  games.reverse();
  rankings.reverse();
  await poll();
  assert.equal(sessions, before);
  games[0].scoreRedFinal = 99;
  await poll();
  assert.equal((await refresh())?.playoffs[0].scoreRedFinal, 99);
  games[0].scoreBlueFinal = null;
  await assert.rejects(poll(), /Invalid FIRST playoff/);
  assert.equal(sessions, before + 1);
});

test("invalid rankings, seats and pick history are rejected before display", async () => {
  const base = { matches: [1], scores: [], rankings: [], rankingsFinal: false, alliances: [], selections: [], playoffs: [] };
  const rank = { rank: 1, teamNumber: 101, matchesPlayed: 0, wins: 0, losses: 0, ties: 0 };
  for (const invalid of [
    { rankings: [rank, rank] },
    { rankings: [rank], rankingsFinal: true },
    { alliances: [{ number: 1, captain: 101, picks: [101] }] },
    { selections: [{ index: 0, team: 101, result: "UNKNOWN" }] },
  ]) {
    const refresh = liveResults("https://results.example", 2025, "USPAHAQ1",
      async () => Response.json({ ...base, ...invalid }));
    await assert.rejects(refresh(), /Invalid FIRST/);
  }
});

test("the browser rejects duplicate and unscheduled static scores", async () => {
  for (const scores of [[match(1, 25), match(1, 30)], [match(2, 25)], [match(1, null)]]) {
    const refresh = liveResults("https://results.example", 2025, "USPAHAQ1",
      async () => Response.json({ matches: [1], scores }));
    await assert.rejects(refresh(), /Invalid live qualification scores/);
  }
});

test("only a complete scoreboard is accepted and missing data after loading is an error", async () => {
  let response = new Response(null, { status: 404 });
  let reads = 0;
  const refresh = liveResults("https://results.example", 2025, "USPAHAQ1", async () => {
    reads++;
    return response;
  });
  assert.equal(await refresh(), null);
  response = Response.json({ matches: [1], available: [1], corrections: {} });
  await assert.rejects(refresh(), /Invalid live qualification scores/);
  assert.equal(reads, 2);
  response = Response.json({ matches: [1], scores: [], rankings: [], rankingsFinal: false, alliances: [], selections: [], playoffs: [] });
  assert.deepEqual((await refresh())?.scores, []);
  response = new Response(null, { status: 404 });
  await assert.rejects(refresh(), /Could not read/);
});

test("quiet event polling backs off across stages", () => {
  assert.deepEqual([0, 1, 2, 3, 10].map((quiet) => refreshDelay(quiet)),
    [60_000, 60_000, 120_000, 240_000, 240_000]);
});
