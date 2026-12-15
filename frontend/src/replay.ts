import type { EventListing } from "./model.ts";

export type Replay = {
  settings_url: string;
  engine_url: string;
  engine_sha256: string;
  history: { key: string; url: string }[];
};

export function priorEvents(replay: Replay, event: EventListing) {
  const key = `${event.date_start}:${event.code}`;
  return replay.history.filter(item => item.key < key);
}

export function replayChanged(current: Replay, next: Replay, event: EventListing) {
  return current.engine_sha256 !== next.engine_sha256 || current.settings_url !== next.settings_url ||
    JSON.stringify(priorEvents(current, event)) !== JSON.stringify(priorEvents(next, event));
}

// Each contribution depends on every preceding event, the calibration and the code.
export async function cacheKey(prefix: string, key: string, url: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([prefix, key, url])));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("canali-ratings", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("events");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function cached(db: IDBDatabase, key: string, value?: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("events", value === undefined ? "readonly" : "readwrite");
    const store = tx.objectStore("events");
    const request = value === undefined ? store.get(key) : store.put(value, key);
    tx.oncomplete = () => resolve(request.result as string | undefined);
    tx.onabort = () => reject(tx.error);
  });
}

async function read(url: string) {
  const response = await fetch(url, { credentials: "omit" });
  if (!response.ok) throw new Error("Could not download season data.");
  return response.text();
}

export async function assembleEvent(py: any, replay: Replay, source: unknown, notify: (message: string) => void) {
  py.globals.set("settings_json", await read(replay.settings_url));
  py.runPython("from browser_season import BrowserSeason\nseason = BrowserSeason(json.loads(settings_json))");
  let prefix = JSON.stringify([replay.engine_sha256, replay.settings_url]);
  const db = await openCache().catch(() => null);
  try {
    for (const [index, item] of replay.history.entries()) {
      notify(`Replaying event ${index + 1} of ${replay.history.length}…`);
      prefix = await cacheKey(prefix, item.key, item.url);
      let delta = db && await cached(db, prefix).catch(() => undefined);
      if (!delta) {
        py.globals.set("source_json", await read(item.url));
        delta = py.runPython("json.dumps(season.delta(json.loads(source_json)), allow_nan=False)") as string;
        if (db) await cached(db, prefix, delta).catch(() => undefined);
      }
      if (JSON.parse(delta).key !== item.key) throw new Error("Event history does not match the catalog.");
      py.globals.set("delta_json", delta);
      py.runPython("season.apply(json.loads(delta_json))");
    }
    notify("Calculating team ratings…");
    py.globals.set("source_json", JSON.stringify(source));
    return JSON.parse(py.runPython("json.dumps(season.forecast(json.loads(source_json)), allow_nan=False)"));
  } finally {
    db?.close();
    py.runPython("del season");
  }
}
