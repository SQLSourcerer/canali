import assert from "node:assert/strict";
import test from "node:test";
import { cacheKey, priorEvents, replayChanged } from "../src/replay.ts";
import type { EventListing } from "../src/model.ts";

const event = { date_start: "2025-12-01", code: "C" } as EventListing;
const replay = {
  engine_url: "/engine.tar", engine_sha256: "engine", settings_url: "/season.json",
  history: ["2025-11-01:A", "2025-12-01:B", "2025-12-01:C", "2025-12-02:D"]
    .map(key => ({ key, url: "/" + key })),
};

test("replay excludes the selected event and future results", () => {
  assert.deepEqual(priorEvents(replay, event), replay.history.slice(0, 2));
  const next = structuredClone(replay);
  next.history[3].url += "-corrected";
  assert.equal(replayChanged(replay, next, event), false);
  next.history[0].url += "-corrected";
  assert.equal(replayChanged(replay, next, event), true);
  assert.equal(replayChanged(replay, { ...replay, settings_url: "/changed" }, event), true);
  assert.equal(replayChanged(replay, { ...replay, engine_sha256: "new" }, event), true);
});

test("a corrected earlier result invalidates all dependent cached ratings", async () => {
  const first = await cacheKey("season", "A", "/one");
  const revised = await cacheKey("season", "A", "/two");
  assert.equal(first, await cacheKey("season", "A", "/one"));
  assert.notEqual(await cacheKey(first, "B", "/same"), await cacheKey(revised, "B", "/same"));
});
