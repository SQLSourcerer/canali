<script lang="ts">
  import { onMount } from "svelte";
  import type { Scoreboard } from "./live-results";
  import { includeResults, priorEvents, replayChanged } from "./replay";
  import EventPage from "./EventPage.svelte";
  import LiveResults from "./LiveResults.svelte";
  import SeasonPage from "./SeasonPage.svelte";
  import {
    INDEX_URL, CATALOG_REFRESH_MS, readPublication, forecastChanged, publicationUrl, catalogForRoute,
    type PublicationIndex,
  } from "./publication";
  import {
    formatDate,
    routeFor,
    statusLabel,
    type Catalog,
    type EventListing,
    type PublishedEvent,
  } from "./model";

  let catalog = $state<Catalog | null>(null);
  let listing = $state<EventListing | null>(null);
  let event = $state<PublishedEvent | null>(null);
  let activeWorker = $state.raw<Worker | null>(null);
  let assembling: Worker | null = null;
  let live: Scoreboard | null = null;
  let generation = 0;
  let progress = $state("");
  let assemblyError = $state("");
  let editing = $state(false);

  async function calculate() {
    if (!listing || !catalog?.replay || (!listing.forecast_url && !(live?.source && listing.event_id))) return;
    const selected = listing;
    const replay = catalog.replay;
    const version = ++generation;
    assembling?.terminate();
    assembling = null;
    progress = "Loading competition records…";
    assemblyError = "";
    const fail = (message: string) => {
      if (version !== generation) return;
      progress = "";
      assemblyError = message;
      assembling?.terminate();
      assembling = null;
    };
    try {
      const source = live?.source ? {
        ...live.source, rankings: live.rankings, alliances: live.alliances,
        event: { code: selected.code, eventId: selected.event_id, typeName: selected.type, dateStart: selected.date_start },
      } : await readPublication<{ event: { code: string } }>(selected.forecast_url!);
      if (version !== generation) return;
      if (source.event.code !== selected.code) throw new Error("Event records do not match the catalog.");
      const worker = new Worker(new URL("./simulation.worker.ts", import.meta.url), { type: "module" });
      assembling = worker;
      const absolute = (path: string) => new URL(publicationUrl(path), location.href).href;
      const engineUrl = absolute(replay.engine_url);
      worker.onerror = () => fail("The ratings worker stopped. Try again on a device with more memory.");
      worker.onmessage = ({ data }) => {
        if (version !== generation) return;
        if (data.kind === "loading") progress = data.message;
        if (data.kind === "error") fail(data.message);
        if (data.kind !== "assembled") return;
        progress = "";
        assembling = null;
        const result = data.result;
        if (event && event.source_snapshot_sha256 === result.source_snapshot_sha256 && event.engine_sha256 === replay.engine_sha256) {
          event.official_order = result.official_order;
          worker.terminate();
          return;
        }
        if (event && editing) {
          updateAvailable = true;
          worker.terminate();
          return;
        }
        activeWorker = worker;
        event = {
          ...selected, ...result, engine_url: engineUrl, engine_sha256: replay.engine_sha256,
          published_at: new Date().toISOString(), source_revision: null,
        };
        updateAvailable = false;
      };
      worker.postMessage({
        engineUrl, engineHash: replay.engine_sha256, source,
        replay: {
          engine_sha256: replay.engine_sha256,
          settings_url: absolute(replay.settings_url),
          history: priorEvents(replay, selected).map(row => ({ ...$state.snapshot(row), url: absolute(row.url) })),
        },
      });
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }

  function receiveResults(next: Scoreboard) {
    live = next;
    void calculate();
  }
  let ready = $state(false);
  let error = $state("");
  let notFound = $state(false);
  let updateAvailable = $state(false);
  let index = $state<PublicationIndex>({ regions: [] });
  const matchOrigin = import.meta.env.VITE_FTC_MATCH_ORIGIN;
  const seasonUrl = $derived(
    catalog ? `/seasons/${catalog.season}/${catalog.region}` : "/",
  );

  onMount(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let checking = false;
    let catalogUrl: string | null = null;
    async function readCatalog(url: string) {
      const current = await readPublication<Catalog>(url, controller.signal);
      if (matchOrigin) {
        const response = await fetch(new URL(`/${current.season}/index.json`, matchOrigin),
          { credentials: "omit", signal: controller.signal });
        if (!response.ok) throw new Error("Could not load the season results index.");
        includeResults(current, await response.json(), matchOrigin);
      }
      return current;
    }
    async function load() {
      index = await readPublication<PublicationIndex>(INDEX_URL, controller.signal);
      const region = catalogForRoute(location.pathname, index);
      if (!region) {
        notFound = true;
        return;
      }
      catalogUrl = region.catalog_url;
      catalog = await readCatalog(catalogUrl);
      if (catalog.season !== region.season || catalog.region !== region.region)
        throw new Error("The published catalog does not match this region.");
      const selected = routeFor(location.pathname, catalog!);
      if (!selected) {
        notFound = true;
        return;
      }
      if (selected === "season") return;
      listing = selected;
      void calculate();
    }
    async function refresh() {
      if (!catalogUrl || checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const next = await readCatalog(catalogUrl);
        if (next.season !== catalog?.season || next.region !== catalog.region)
          throw new Error("The published catalog does not match this region.");
        const selected = routeFor(location.pathname, next);
        if (listing) {
          if (!selected || selected === "season" || !next.replay || !catalog.replay) {
            updateAvailable = true;
          } else if (forecastChanged(listing, selected) || replayChanged(catalog.replay, next.replay, selected)) {
            listing = selected;
            catalog = next;
            if (listing.forecast_url || live?.source) void calculate();
            else updateAvailable = true;
          }
        } else if (selected === "season") {
          catalog = next;
        } else if (selected) {
          updateAvailable = true;
        }
      } catch {
        // Keep the loaded publication and any running scenario through a failed refresh.
      } finally {
        checking = false;
      }
    }
    load()
      .then(() => {
        if (controller.signal.aborted) return;
        timer = window.setInterval(refresh, CATALOG_REFRESH_MS);
        document.addEventListener("visibilitychange", refresh);
      })
      .catch((e) => {
        if (e.name !== "AbortError") error = e.message;
      })
      .finally(() => (ready = true));
    return () => {
      generation++;
      assembling?.terminate();
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  });
</script>

<svelte:head
  ><title
    >{listing ? `${listing.name} · Canali` : `${catalog?.region_name ?? "FIRST Tech Challenge"} · Canali`}</title
  ></svelte:head
>
<header class="site-header">
  <a class="brand" href={seasonUrl} aria-label="Canali season home"
    ><span class="brand-mark" aria-hidden="true">c/</span><span
      >canali<span class="brand-dot">.</span></span
    ></a
  >
  <nav aria-label="Main navigation">
    <a class="active" href={seasonUrl}>{catalog?.region_name ?? "Season"} events</a>
    {#if event}
      <a href="#alliance-picks">Alliance picks</a>
      <a href="#notes">How to read this</a>
    {/if}
  </nav>
  <span class="header-caption">FIRST TECH CHALLENGE</span>
</header>
{#if listing?.event_id && matchOrigin}
  <LiveResults origin={matchOrigin} season={listing.season} code={listing.code} windows={listing.poll_windows} onResults={receiveResults} />
{/if}
{#if progress}
  <aside class="publication-update" role="status">{progress}</aside>
{:else if assemblyError}
  <aside class="publication-update" role="alert">
    <span>{event ? "Forecast still uses earlier results. " : ""}{assemblyError}</span>
    <button onclick={calculate}>Retry</button>
  </aside>
{/if}
{#if updateAvailable}
  <aside class="publication-update" role="status">
    <span>Updated results are available.{#if event}{" "}Your current scenario is unchanged.{/if}</span>
    <button onclick={() => location.reload()}>Load update</button>
  </aside>
{/if}
{#if error}
  <main class="empty">
    <p class="eyebrow">DATA UNAVAILABLE</p>
    <h1>We couldn’t load this page.</h1>
    <p role="alert">{error}</p>
    <button onclick={() => location.reload()}>Try again</button>
  </main>
{:else if !ready}
  <main class="empty" aria-busy="true">
    <p class="eyebrow">CANALI / FIRST TECH CHALLENGE</p>
    <h1>Loading the season…</h1>
  </main>
{:else if notFound || !catalog}
  <main class="empty">
    <p class="eyebrow">PAGE NOT FOUND</p>
    <h1>This event isn’t in the published season.</h1>
    <a href={seasonUrl}>Browse events →</a>
  </main>
{:else if event && activeWorker}
  {#key activeWorker}
    <EventPage {event} initialWorker={activeWorker} onEditing={value => editing = value}
      region={catalog.region} regionName={catalog.region_name} />
  {/key}
{:else if listing && (progress || assemblyError)}
  <main class="empty" aria-busy={!!progress}><h1>{listing.name}</h1></main>
{:else if listing}
  <main class="empty">
    <p class="eyebrow">{listing.type} / {formatDate(listing.date_start)}</p>
    <h1>{listing.name}</h1>
    <p class="status-pill">{statusLabel(listing.status)}</p>
    <p>{listing.city} · {listing.venue}</p>
    <p>
      Forecast inputs are unavailable for this event. Check the official source
      for competition results.
    </p>
    <div class="event-links">
      <a href={seasonUrl}>← All events</a>{#if listing.source_url}<a
          href={listing.source_url}
          target="_blank"
          rel="noreferrer">Official event results ↗</a
        >{/if}
    </div>
  </main>
{:else}
  {#if index.regions.length > 1}
    <nav class="region-navigation" aria-label="Published regions">
      {#each index.regions as region}
        <a href={`/seasons/${region.season}/${region.region}`}
          aria-current={catalog.season === region.season && catalog.region === region.region ? "page" : undefined}
          >{region.region_name} / {region.season}–{String(region.season + 1).slice(-2)}</a>
      {/each}
    </nav>
  {/if}
  <SeasonPage {catalog} />
{/if}
<footer>
  <span
    >canali<span class="brand-dot">.</span>
    <span class="footer-description">A clearer view of an uncertain field.</span
    ></span
  ><span>Independent FTC statistics</span>
</footer>

<style>
  .region-navigation {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    padding-top: 1rem;
    padding-bottom: 1rem;
  }
  .publication-update {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 1rem;
    padding: 1rem;
    border-bottom: 1px solid currentColor;
  }
</style>
