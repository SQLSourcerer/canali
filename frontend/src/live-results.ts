type Match = {
  matchNumber: number;
  scoreRedFinal: number;
  scoreBlueFinal: number;
};
type Result = { revision: string; match: Match };
const digest = /^[0-9a-f]{64}$/;
const parallelReads = 6;

export function qualificationRefreshDelay(quietPolls: number, complete: boolean) {
  if (complete) return 300_000;
  return 60_000 * 2 ** Math.min(Math.max(quietPolls - 1, 0), 2);
}

export function liveQualifications(origin: string, season: number, code: string, fetcher = fetch) {
  const prefix = new URL(`/${season}/${encodeURIComponent(code)}/`, origin);
  let results = new Map<number, Result>();
  let loaded = false;

  async function request(path: string, signal?: AbortSignal) {
    return fetcher(new URL(path, prefix), { signal, credentials: "omit" });
  }

  return async function refresh(signal?: AbortSignal) {
    const manifest = await request("manifest.json", signal);
    if (manifest.status === 404 && !loaded) return null;
    if (!manifest.ok) throw new Error("Could not read the live qualification manifest.");
    const revision = await manifest.text();
    const { matches: ids, available, corrections } = JSON.parse(revision) as {
      matches: number[];
      available: number[];
      corrections: Record<string, string | null>;
    };
    if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id) || id < 1) ||
        new Set(ids).size !== ids.length) {
      throw new Error("Invalid live qualification schedule.");
    }
    if (!Array.isArray(available) || new Set(available).size !== available.length ||
        available.some((id) => !ids.includes(id)) ||
        !corrections || typeof corrections !== "object" || Array.isArray(corrections)) {
      throw new Error("Invalid live qualification manifest.");
    }
    const next = new Map<number, Result>();
    const requested: number[] = [];
    for (const id of available) {
      const correction = corrections[id];
      if (correction !== undefined && (typeof correction !== "string" || !digest.test(correction))) {
        throw new Error("Invalid qualification result revision.");
      }
      const previous = results.get(id);
      if (previous?.revision === (correction ?? "first")) next.set(id, previous);
      else requested.push(id);
    }
    for (let start = 0; start < requested.length; start += parallelReads) {
      await Promise.all(requested.slice(start, start + parallelReads).map(async (id) => {
        const correction = corrections[id];
        const path = correction ? `qual/revisions/${id}-${correction}.json` : `qual/${id}.json`;
        const response = await request(path, signal);
        if (!response.ok) throw new Error(`Could not read qualification match ${id}.`);
        const match = await response.json() as Match;
        if (match.matchNumber !== id || !Number.isFinite(match.scoreRedFinal) ||
            !Number.isFinite(match.scoreBlueFinal)) {
          throw new Error(`Invalid result for qualification match ${id}.`);
        }
        next.set(id, { revision: correction ?? "first", match });
      }));
    }
    loaded = true;
    results = next;
    return {
      scheduled: ids.length,
      complete: ids.every((id) => results.has(id) || corrections[id] === null),
      revision,
      matches: ids.flatMap((id) => {
        const result = results.get(id);
        return result ? [result.match] : [];
      }),
    };
  };
}
