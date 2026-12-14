const FIRST_API = "https://ftc-api.firstinspires.org/v2.0";
const season = "[0-9]{4}";
const event = "[A-Z0-9]{1,32}";
const level = "(?:qual|playoff)";
const eventPath = new RegExp(
  `^/${season}/(?:schedule/${event}/${level}/hybrid|scores/${event}/${level}|alliances/${event})$`,
);
const teamsPath = new RegExp(`^/${season}/teams$`);
const eventsPath = new RegExp(`^/${season}/events$`);
const eventCode = new RegExp(`^${event}$`);
const page = /^[1-9][0-9]{0,2}$/;

function firstPath(url) {
  const path = url.pathname.slice("/api/ftc".length);
  if (teamsPath.test(path)) {
    const params = url.searchParams;
    const code = params.get("eventCode");
    const pageNumber = params.get("page");
    if (
      !eventCode.test(code ?? "") ||
      (pageNumber !== null && !page.test(pageNumber)) ||
      params.size !== (pageNumber === null ? 1 : 2)
    ) return null;

    const query = new URLSearchParams({ eventCode: code });
    if (pageNumber !== null && pageNumber !== "1") query.set("page", pageNumber);
    return `${path}?${query}`;
  }
  if (!url.search && (eventsPath.test(path) || eventPath.test(path))) return path;
  return null;
}

function error(status, message, headers) {
  return Response.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

export function fetchFirst(path, env) {
  return fetch(FIRST_API + path, {
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${btoa(`${env.FTC_USERNAME}:${env.FTC_TOKEN}`)}`,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/ftc/")) return error(404, "Unknown FTC API route.");
    if (request.method !== "GET") {
      return error(405, "Only GET is supported.", { Allow: "GET" });
    }
    const path = firstPath(url);
    if (!path) return error(404, "Unknown FTC API route.");
    if (!env.FTC_USERNAME || !env.FTC_TOKEN) {
      return error(503, "FIRST API credentials are unavailable.");
    }

    const cache = globalThis.caches?.default;
    const key = new Request(`${url.origin}/api/ftc${path}`);
    const cached = await cache?.match(key);
    if (cached) return cached;

    let upstream;
    try {
      upstream = await fetchFirst(path, env);
    } catch {
      return error(502, "FIRST API could not be reached.");
    }
    if (upstream.status === 429 || upstream.status === 503) {
      const retryAfter = upstream.headers.get("Retry-After");
      return error(upstream.status, "FIRST API is temporarily unavailable.",
        retryAfter ? { "Retry-After": retryAfter } : undefined);
    }
    if (upstream.status === 404) return error(404, "FIRST API data was not found.");
    if (upstream.status !== 204 &&
        (upstream.status !== 200 || !upstream.headers.get("Content-Type")?.includes("application/json"))) {
      return error(502, "FIRST API returned an unexpected response.");
    }

    const response = new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": eventsPath.test(path) ? "public, max-age=300" : "public, max-age=30",
      },
    });
    if (cache) ctx.waitUntil(cache.put(key, response.clone()));
    return response;
  },
};
