type Match = {
  matchNumber: number;
  scoreRedFinal: number;
  scoreBlueFinal: number;
};

type Ranking = {
  rank: number;
  teamNumber: number;
  matchesPlayed: number;
  wins: number | null;
  losses: number | null;
  ties: number | null;
};

type Playoff = {
  series: number;
  matchNumber: number;
  level: "PLAYOFF" | "SEMIFINAL" | "FINAL";
  red: number[];
  blue: number[];
  scoreRedFinal: number | null;
  scoreBlueFinal: number | null;
};

export type Scoreboard = {
  source?: Record<string, unknown>;
  matches: number[];
  scores: Match[];
  rankings: Ranking[];
  rankingsFinal: boolean;
  alliances: { number: number; captain: number | null; picks: number[] }[];
  selections: { index: number; team: number; result: "CAPTAIN" | "ACCEPT" | "DECLINE" | "REMOVE" }[];
  playoffs: Playoff[];
};

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const teams = (ids: number[]) => Array.isArray(ids) && ids.every(positive) && new Set(ids).size === ids.length;

export function compareGames(a: Playoff, b: Playoff) {
  return a.series - b.series || a.matchNumber - b.matchNumber;
}

// Apply the same checks before replacing the public file and before displaying it.
export function validateScoreboard(data: Scoreboard) {
  const { matches, scores, rankings, rankingsFinal, alliances, selections, playoffs } = data;
  if (!teams(matches) || !matches.length || matches.some((id, i) => i > 0 && id <= matches[i - 1])) {
    throw new Error("Invalid live qualification schedule.");
  }
  const scheduled = new Set(matches);
  if (!Array.isArray(scores) || scores.some((match, i) =>
    !scheduled.has(match?.matchNumber) || !Number.isFinite(match.scoreRedFinal) ||
    !Number.isFinite(match.scoreBlueFinal) || (i > 0 && match.matchNumber <= scores[i - 1].matchNumber))) {
    throw new Error("Invalid live qualification scores.");
  }
  if (!Array.isArray(rankings) || !teams(rankings.map(r => r.teamNumber)) ||
      rankings.some((r, i) => !positive(r.rank) || (i > 0 && r.rank < rankings[i - 1].rank) ||
        !count(r.matchesPlayed) || [r.wins, r.losses, r.ties].some(n => n !== null && !count(n))) ||
      typeof rankingsFinal !== "boolean" || (rankingsFinal && (!rankings.length ||
        scores.length !== matches.length || rankings.some((r, i) => r.rank !== i + 1)))) {
    throw new Error("Invalid FIRST rankings.");
  }
  if (!Array.isArray(alliances) || alliances.some((a, i) =>
    !positive(a.number) || (i > 0 && a.number <= alliances[i - 1].number) ||
    (a.captain !== null && !positive(a.captain)) || !teams(a.picks)) ||
    !teams(alliances.flatMap(a => a.captain === null ? a.picks : [a.captain, ...a.picks]))) {
    throw new Error("Invalid FIRST alliances.");
  }
  if (!Array.isArray(selections) || selections.some((s, i) =>
    !count(s.index) || (i > 0 && s.index <= selections[i - 1].index) || !positive(s.team) ||
    !["CAPTAIN", "ACCEPT", "DECLINE", "REMOVE"].includes(s.result))) {
    throw new Error("Invalid FIRST selection log.");
  }
  if (!Array.isArray(playoffs) || playoffs.some((game, i) =>
    !positive(game.series) || !positive(game.matchNumber) || (i > 0 && compareGames(game, playoffs[i - 1]) <= 0) ||
    !["PLAYOFF", "SEMIFINAL", "FINAL"].includes(game.level) ||
    !Array.isArray(game.red) || !Array.isArray(game.blue) || !teams([...game.red, ...game.blue]) ||
    !(game.scoreRedFinal === null && game.scoreBlueFinal === null) &&
    !(Number.isFinite(game.scoreRedFinal) && Number.isFinite(game.scoreBlueFinal)))) {
    throw new Error("Invalid FIRST playoff schedule.");
  }
}

export function refreshDelay(quietPolls: number) {
  return 60_000 * 2 ** Math.min(Math.max(quietPolls - 1, 0), 2);
}

export function nextRefresh(windows: [number, number][], now: number, quietPolls: number) {
  for (const [start, stop] of windows) {
    if (now < start) return Math.min(start - now, 2_147_483_647);
    if (now < stop) return refreshDelay(quietPolls);
  }
  return null;
}

export function liveResults(origin: string, season: number, code: string, fetcher = fetch) {
  const url = new URL(`/${season}/${encodeURIComponent(code)}/manifest.json`, origin);
  let loaded = false;

  return async function refresh(signal?: AbortSignal) {
    const response = await fetcher(url, { signal, credentials: "omit" });
    if (response.status === 404 && !loaded) return null;
    if (!response.ok) throw new Error("Could not read the live event scoreboard.");
    const revision = await response.text();
    const data: Scoreboard = JSON.parse(revision);
    validateScoreboard(data);
    loaded = true;
    return { ...data, revision };
  };
}
