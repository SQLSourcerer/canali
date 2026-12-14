export type Invitation = { captain: string; partner: string; accepted: boolean };
export type Ratings = Record<string, number>;

export function availableTeams(order: string[], history: Invitation[]) {
  const taken = new Set(history.filter(entry => entry.accepted)
    .flatMap(entry => [entry.captain, entry.partner]));
  return order.filter(team => !taken.has(team));
}

export function candidates(remaining: string[], captain: string, declined: Set<string>, ratings: Ratings) {
  return remaining.filter(team => team !== captain && !declined.has(team))
    .sort((a, b) => ratings[b] - ratings[a] || Number(a) - Number(b));
}

// Play out the alternative from the current invitation. A declined team
// stays in rank order for captaincy but cannot receive another invitation.
export function afterDecline(
  remaining: string[], partner: string, declined: Set<string>,
  ratings: Ratings, seed: number, count: number,
) {
  const blocked = new Set([...declined, partner]);
  let pool = remaining;
  const guaranteed = pool.indexOf(partner) <= count - seed;
  for (let next = seed; next <= count; next++) {
    const lead = pool[0];
    const pick = candidates(pool, lead, blocked, ratings)[0];
    if (!pick) return { kind: "incomplete" } as const;
    if (lead === partner) {
      return {
        kind: "captain", seed: next, pick, guaranteed,
        points: ratings[partner] + ratings[pick],
      } as const;
    }
    pool = pool.filter(team => team !== lead && team !== pick);
  }
  return { kind: "unpaired" } as const;
}

// Compare the same one-decimal projections shown on the board. These bands
// describe the size of a trade-off, not the probability of a match outcome.
export function comparePairs(proposed: number, other: number) {
  const points = (value: number) => Math.round(Number(value.toFixed(1)) * 10);
  const left = points(proposed);
  const right = points(other);
  const gap = Math.abs(left - right);
  const best = Math.max(left, right);
  const band = gap === 0 ? "even" : gap * 20 <= best ? "close" : gap * 10 <= best ? "moderate" : "large";
  return {
    gap: gap / 10,
    proposedAhead: left > right,
    band,
  };
}

export function invitationAdvice(comparison: ReturnType<typeof comparePairs>, guaranteed: boolean) {
  const { band, proposedAhead } = comparison;
  if (!guaranteed && !proposedAhead && band !== "even") return "Weigh the playoff risk";
  if (band === "even") return "Even on points";
  if (band === "close") return "Close call";
  if (band === "moderate") return proposedAhead ? "Lean toward accepting" : "Lean toward declining";
  return proposedAhead ? "Strong case to accept" : "Strong case to decline";
}
