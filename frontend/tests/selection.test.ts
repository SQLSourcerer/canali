import test from "node:test";
import assert from "node:assert/strict";
import { afterDecline, availableTeams, candidates, comparePairs, invitationAdvice } from "../src/selection.ts";

const order = ["1", "2", "3", "4", "5", "6"];
const ratings = { "1": 20, "2": 60, "3": 50, "4": 25, "5": 30, "6": 30 };

test("acceptance promotes the next free captain and undo restores the pair", () => {
  const history = [
    { captain: "1", partner: "3", accepted: false },
    { captain: "1", partner: "2", accepted: true },
  ];
  const remaining = availableTeams(order, history);
  assert.deepEqual(remaining, ["3", "4", "5", "6"]);
  assert.deepEqual(candidates(remaining, remaining[0], new Set(["3"]), ratings), ["5", "6", "4"]);
  assert.deepEqual(availableTeams(order, history.slice(0, -1)), order);
  assert.deepEqual(candidates(order, "1", new Set(["3"]), ratings), ["2", "5", "6", "4"]);
});

test("declining leaves the current captain to take the best eligible replacement", () => {
  assert.deepEqual(afterDecline(order, "2", new Set(), ratings, 1, 3), {
    kind: "captain", seed: 2, pick: "5", points: 90, guaranteed: true,
  });
  assert.deepEqual(afterDecline(order, "2", new Set(["3"]), ratings, 1, 3), {
    kind: "captain", seed: 2, pick: "6", points: 90, guaranteed: true,
  });
});

test("a captain spot that depends on another high rank being picked is conditional", () => {
  assert.deepEqual(afterDecline(order, "3", new Set(), ratings, 1, 2), {
    kind: "captain", seed: 2, pick: "5", points: 80, guaranteed: false,
  });
  assert.equal(afterDecline(order, "4", new Set(), ratings, 1, 2).kind, "unpaired");
});

test("last invitation cannot lead to another captain spot", () => {
  assert.equal(afterDecline(["4", "5", "6"], "5", new Set(), ratings, 3, 3).kind, "unpaired");
  assert.equal(afterDecline(["4", "5"], "5", new Set(), ratings, 3, 3).kind, "incomplete");
});

test("pair gaps use displayed scores and the stronger pair as the reference", () => {
  assert.equal(comparePairs(0, 0).band, "even");
  assert.equal(comparePairs(42.01, 42.04).band, "even");
  assert.deepEqual(comparePairs(76, 80), { gap: 4, band: "close", proposedAhead: false });
  assert.equal(comparePairs(80, 75.9).band, "moderate");
  assert.equal(comparePairs(72, 80).band, "moderate");
  assert.equal(comparePairs(71.9, 80).band, "large");
});

test("small advantages allow either choice and uncertain captaincy tempers a decline", () => {
  assert.equal(invitationAdvice(comparePairs(99, 100), true), "Close call");
  assert.equal(invitationAdvice(comparePairs(100, 99), true), "Close call");
  assert.equal(invitationAdvice(comparePairs(94, 100), true), "Lean toward declining");
  assert.equal(invitationAdvice(comparePairs(100, 94), true), "Lean toward accepting");
  assert.equal(invitationAdvice(comparePairs(80, 100), true), "Strong case to decline");
  assert.equal(invitationAdvice(comparePairs(80, 100), false), "Weigh the playoff risk");
});
