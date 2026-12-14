import { fetchFirst } from "./ftc-gateway.js";

const json = { contentType: "application/json" };
const current = { ...json, cacheControl: "public, max-age=15" };
const immutable = { ...json, cacheControl: "public, max-age=31536000, immutable" };
const create = { etagDoesNotMatch: "*" };
const encoder = new TextEncoder();

async function revision(document) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(document));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readMatches(source) {
  if (!Array.isArray(source.schedule) || !source.schedule.length) {
    throw new Error("FIRST returned an empty or invalid qualification schedule.");
  }
  const matches = new Map();
  for (const row of source.schedule) {
    const { matchNumber, tournamentLevel, scoreRedFinal, scoreBlueFinal } = row;
    const completed = Number.isFinite(scoreRedFinal) && Number.isFinite(scoreBlueFinal);
    const pending = scoreRedFinal === null && scoreBlueFinal === null;
    if (!Number.isSafeInteger(matchNumber) || matchNumber < 1 || matches.has(matchNumber) ||
        !["QUALIFICATION", "QUAL", "QUALS"].includes(tournamentLevel) ||
        (!completed && !pending) || !Array.isArray(row.teams)) {
      throw new Error("FIRST returned an invalid qualification match.");
    }
    matches.set(matchNumber, completed ? JSON.stringify(row) : null);
  }
  return matches;
}

async function updatePointer(bucket, key, previous, body) {
  const written = await bucket.put(key, body, {
    httpMetadata: current,
    onlyIf: previous ? { etagMatches: previous.etag } : create,
  });
  if (!written) throw new Error("Another FTC poll updated the event.");
}

export async function publishQualifications(bucket, prefix, loadSource) {
  const manifestKey = `${prefix}/manifest.json`;
  const matchPrefix = `${prefix}/qual/`;
  const prior = await bucket.get(manifestKey);
  const bases = new Map();
  let cursor;
  do {
    const page = await bucket.list({ prefix: matchPrefix, delimiter: "/", include: ["customMetadata"], cursor });
    for (const object of page.objects) bases.set(object.key, object.customMetadata?.revision);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const [oldManifest, source] = await Promise.all([prior?.text(), loadSource()]);
  if (source === null || (Array.isArray(source.schedule) && !source.schedule.length)) return;
  const matches = readMatches(source);
  const ids = [...matches.keys()].sort((a, b) => a - b);
  const oldCorrections = oldManifest ? JSON.parse(oldManifest).corrections : {};
  const corrections = {};
  const available = [];
  for (const number of ids) {
    const body = matches.get(number);
    const key = `${matchPrefix}${number}.json`;
    const original = bases.get(key);
    if (body === null) {
      if (original) corrections[number] = null;
      continue;
    }
    available.push(number);
    const digest = await revision(body);
    if (!original) {
      const written = await bucket.put(key, body, {
        httpMetadata: immutable,
        customMetadata: { revision: digest },
        onlyIf: create,
      });
      if (!written) throw new Error("Another FTC poll published the first result.");
    } else if (digest !== original) {
      if (digest !== oldCorrections[number]) {
        await bucket.put(`${matchPrefix}revisions/${number}-${digest}.json`, body, {
          httpMetadata: immutable,
          onlyIf: create,
        });
      }
      corrections[number] = digest;
    }
  }
  const manifest = JSON.stringify({ matches: ids, available, corrections });
  if (manifest !== oldManifest) await updatePointer(bucket, manifestKey, prior, manifest);
}

export async function pollQualifications(env) {
  const target = /^(\d{4})\/([A-Za-z0-9_-]{1,50})$/.exec(env.FTC_EVENT ?? "");
  if (!target || !env.FTC_USERNAME || !env.FTC_TOKEN) {
    throw new Error("Set FTC_EVENT, FTC_USERNAME and FTC_TOKEN for the FTC poller.");
  }
  const [, season, code] = target;
  await publishQualifications(env.MATCHES, `${season}/${code}`, async () => {
    const response = await fetchFirst(`/${season}/schedule/${code}/qual/hybrid`, env);
    if (response.status === 404 || response.status === 204) return null;
    if (!response.ok) throw new Error(`FIRST qualification schedule returned ${response.status}.`);
    return response.json();
  });
}

export default {
  scheduled(_controller, env) {
    return pollQualifications(env);
  },
};
