import { fetchFirst } from "./ftc-gateway.js";
import { compareGames, validateScoreboard } from "./src/live-results.ts";

// Each PUT replaces the whole site, so include the other scoreboards in every deployment.
const resultsScript = "/scripts/canali-results";
const headers = "/*\n  Access-Control-Allow-Origin: *\n  Cache-Control: public, max-age=15\n";

function scoreboard(schedule, standings, seated, log, bracket) {
  const matches = [];
  const scores = [];
  const appearances = new Map();
  for (const row of schedule) {
    const { matchNumber, tournamentLevel, scoreRedFinal, scoreBlueFinal } = row;
    const completed = Number.isFinite(scoreRedFinal) && Number.isFinite(scoreBlueFinal);
    const pending = scoreRedFinal === null && scoreBlueFinal === null;
    if (!["QUALIFICATION", "QUAL", "QUALS"].includes(tournamentLevel) ||
        (!completed && !pending) || !Array.isArray(row.teams)) {
      throw new Error("FIRST returned an invalid qualification match.");
    }
    matches.push(matchNumber);
    for (const { teamNumber, surrogate } of row.teams) {
      appearances.set(teamNumber, (appearances.get(teamNumber) ?? 0) + (surrogate ? 0 : 1));
    }
    if (completed) scores.push({ matchNumber, scoreRedFinal, scoreBlueFinal });
  }
  matches.sort((a, b) => a - b);
  scores.sort((a, b) => a.matchNumber - b.matchNumber);
  const rankings = standings.map(({ rank, teamNumber, matchesPlayed, wins, losses, ties }) => ({
    rank, teamNumber, matchesPlayed, wins: wins ?? null, losses: losses ?? null, ties: ties ?? null,
  })).sort((a, b) => a.rank - b.rank || a.teamNumber - b.teamNumber);
  const rankingsFinal = scores.length === matches.length && rankings.length > 0 &&
    rankings.length === appearances.size && rankings.every((r, i) =>
      r.rank === i + 1 && r.matchesPlayed === appearances.get(r.teamNumber));
  const alliances = seated.map(row => ({
    number: row.number,
    captain: row.captain?.teamNumber ?? null,
    picks: [row.round1, row.round2, row.round3].flatMap(slot => slot?.teamNumber == null ? [] : [slot.teamNumber]),
  })).sort((a, b) => a.number - b.number);
  const selections = log.map(({ index, team, result }, position) => ({
    index: index ?? position, team, result: result.trim().toUpperCase(),
  })).sort((a, b) => a.index - b.index);
  const playoffs = bracket.map(row => {
    const side = color => row.teams.filter(slot => slot.station.startsWith(color) && slot.teamNumber != null)
      .sort((a, b) => a.station < b.station ? -1 : 1).map(slot => slot.teamNumber);
    return {
      series: row.series, matchNumber: row.matchNumber, level: row.tournamentLevel,
      red: side("Red"), blue: side("Blue"), scoreRedFinal: row.scoreRedFinal, scoreBlueFinal: row.scoreBlueFinal,
    };
  }).sort(compareGames);
  const data = { matches, scores, rankings, rankingsFinal, alliances, selections, playoffs };
  validateScoreboard(data);
  return data;
}

function scheduleRows(rows) {
  return rows.map(({ matchNumber, tournamentLevel, series, scoreRedFinal, scoreBlueFinal, scoreRedFoul, scoreBlueFoul, teams }) => ({
    matchNumber, tournamentLevel, series, scoreRedFinal, scoreBlueFinal, scoreRedFoul, scoreBlueFoul,
    teams: teams.map(({ station, teamNumber, surrogate, noShow, dq }) => ({ station, teamNumber, surrogate, noShow, dq }))
      .sort((a, b) => String(a.station).localeCompare(String(b.station))),
  })).sort((a, b) => (a.series ?? 0) - (b.series ?? 0) || a.matchNumber - b.matchNumber);
}

export async function assetMetadata(body) {
  const bytes = new TextEncoder().encode(body);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest, 0, 16), b => b.toString(16).padStart(2, "0")).join("");
  return { hash, size: bytes.length };
}

async function deploy(env, manifest, changed) {
  const root = `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/workers`;
  async function api(endpoint, data, token = env.CF_RESULTS_TOKEN, method = "POST") {
    const response = await fetch(root + endpoint, {
      method,
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(typeof data === "string" && { "Content-Type": "application/json" }),
      },
      body: data,
    });
    if (!response.ok) throw new Error(`Cloudflare ${endpoint} returned ${response.status}.`);
    const reply = await response.json();
    if (!reply.success || !reply.result) throw new Error(`Cloudflare ${endpoint} failed.`);
    return reply.result;
  }

  const session = await api(resultsScript + "/assets-upload-session", JSON.stringify({ manifest }));
  if (!session.jwt || !Array.isArray(session.buckets)) throw new Error("Invalid asset upload session.");
  let completion = session.jwt;
  for (const bucket of session.buckets) {
    const files = new FormData();
    for (const hash of bucket) {
      const path = Object.keys(manifest).find(key => manifest[key].hash === hash);
      if (!path) throw new Error("Unexpected asset upload request.");
      let body = changed[path];
      if (body === undefined) {
        const old = await env.RESULTS.fetch("https://results.internal" + path);
        if (!old.ok) throw new Error("Could not retain " + path);
        body = await old.text();
        if ((await assetMetadata(body)).hash !== hash) throw new Error("Results changed during upload.");
      }
      const bytes = new TextEncoder().encode(body);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      files.set(hash, new Blob([btoa(binary)], { type: "application/json" }), hash);
    }
    const upload = await api("/assets/upload?base64=true", files, session.jwt);
    completion = upload.jwt;
  }
  if (!completion) throw new Error("Missing asset completion token.");

  const script = new FormData();
  script.set("metadata", JSON.stringify({
    compatibility_date: "2026-10-19",
    assets: { jwt: completion, config: { not_found_handling: "none", _headers: headers } },
  }));
  await api(resultsScript, script, env.CF_RESULTS_TOKEN, "PUT");
}

async function readFirst(path, env) {
  const response = await fetchFirst(path, env);
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw new Error(`FIRST ${path} returned ${response.status}.`);
  const body = await response.text();
  return body.trim() ? JSON.parse(body) : null;
}

function collection(source, key) {
  if (source === null || (typeof source === "object" && !Object.keys(source).length)) return [];
  const rows = source[key] ?? source[key[0].toUpperCase() + key.slice(1)];
  if (!Array.isArray(rows)) throw new Error(`Invalid FIRST ${key}.`);
  return rows;
}

export async function fetchScoreboard(env, code, pause = () => new Promise(resolve => setTimeout(resolve, 500))) {
  const season = env.FTC_SEASON;
  const schedule = collection(await readFirst(`/${season}/schedule/${code}/qual/hybrid`, env), "schedule");
  if (!schedule.length) return;
  async function next(path, key) {
    await pause();
    const source = await readFirst(`/${season}/${path}`, env);
    return key ? collection(source, key) : source;
  }
  const rankings = await next(`rankings/${code}`, "rankings");
  const alliances = await next(`alliances/${code}`, "alliances");
  const selections = await next(`alliances/${code}/selection`, "selections");
  const playoffs = await next(`schedule/${code}/playoff/hybrid`, "schedule");
  const data = scoreboard(schedule, rankings, alliances, selections, playoffs);
  const teams = [];
  for (let page = 1; ; page++) {
    const roster = await next(`teams?eventCode=${code}&page=${page}`);
    for (const { teamNumber, nameShort, city, rookieYear } of collection(roster, "teams")) {
      teams.push({ teamNumber, nameShort, city, rookieYear });
    }
    if (page >= (roster?.pageTotal ?? 1)) break;
    if (page >= 10) throw new Error("Unexpected FIRST roster pagination.");
  }
  data.source = {
    teams: { teams: teams.sort((a, b) => a.teamNumber - b.teamNumber) },
    schedule: { schedule: scheduleRows(schedule) },
    scores: { matchScores: data.scores.length ? await next(`scores/${code}/qual`, "matchScores") : [] },
    playoff_schedule: { schedule: scheduleRows(playoffs) },
    playoff_scores: { matchScores: data.playoffs.some(g => g.scoreRedFinal !== null)
      ? await next(`scores/${code}/playoff`, "matchScores") : [] },
    awards: (await next(`awards/${code}`, "awards")).map(({ awardId, teamNumber, series }) => ({ awardId, teamNumber, series })),
    advancement: Number(season) >= 2025 ? await next(`advancement/${code}`) : null,
    advancement_points: Number(season) >= 2025 ? await next(`advancement/${code}/points`) : null,
  };
  return data;
}

export async function publishStaticResults(env, code, pause) {
  if (!/^[a-f0-9]{32}$/i.test(env.CF_ACCOUNT_ID ?? "") || !env.CF_RESULTS_TOKEN) {
    throw new Error("Set CF_ACCOUNT_ID and CF_RESULTS_TOKEN for the results publisher.");
  }
  const season = env.FTC_SEASON;
  if (!/^\d{4}$/.test(season) || !/^[A-Za-z0-9_-]{1,50}$/.test(code) || !env.FTC_USERNAME || !env.FTC_TOKEN) {
    throw new Error("Invalid season, event code or FIRST credentials.");
  }
  const data = await fetchScoreboard(env, code, pause);
  if (!data) return;
  const body = JSON.stringify(data);
  const indexPath = `/${season}/index.json`;
  const path = `/${season}/${code}/manifest.json`;
  const previous = await env.RESULTS.fetch("https://results.internal" + indexPath);
  if (!previous.ok) throw new Error("Missing season results index.");
  const index = await previous.json();
  const asset = await assetMetadata(body);
  if (index[code]?.hash === asset.hash) return;
  index[code] = { ...asset, played: data.scores.length, scheduled: data.matches.length };
  const summary = JSON.stringify(index);
  const manifest = { [indexPath]: await assetMetadata(summary) };
  for (const [event, { hash, size }] of Object.entries(index)) {
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(event)) throw new Error("Invalid event in results index.");
    manifest[`/${season}/${event}/manifest.json`] = { hash, size };
  }
  await deploy(env, manifest, { [indexPath]: summary, [path]: body });
}

export default {
  async scheduled(controller, env) {
    const { FTC_SEASON: season, FTC_REGION: region } = env;
    if (!/^\d{4}$/.test(season) || !/^[A-Z0-9]+$/.test(region)) throw new Error("Invalid season or region.");
    const response = await env.CATALOG.fetch(`https://catalog.internal/generated/catalogs/${season}/${region}.json`);
    if (!response.ok) throw new Error("Missing regional catalog.");
    const { events } = await response.json();
    const now = controller.scheduledTime;
    const active = events.filter(e => e.event_id && e.poll_windows.some(([start, stop]) => start <= now && now < stop));
    // Rotate overlapping windows so only one writer updates the results site per tick.
    if (active.length) await publishStaticResults(env, active[Math.floor(now / 60_000) % active.length].code);
  },
};
