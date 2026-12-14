<script module lang="ts">
  type Alliance = { win: number; teams: { team: number; points: number }[] };
  export type Match = { number: number; red: Alliance; blue: Alliance; tie: number };
</script>

<script lang="ts">
  import { onDestroy } from "svelte";
  import { hasUpcomingQualifications, type PublishedEvent } from "./model";

  let { event, initialMatches, initialError }: {
    event: PublishedEvent; initialMatches: Match[] | null; initialError: string;
  } = $props();
  const schedule = $derived(event.snapshot.schedule);
  const hasUpcoming = $derived(hasUpcomingQualifications(event.snapshot));
  let retriedMatches = $state<Match[] | null>(null);
  let retryError = $state("");
  let retrying = $state(false);
  const matches = $derived(initialMatches ?? retriedMatches);
  const error = $derived(retryError || initialError);
  let worker: Worker | null = null;

  function stop() {
    worker?.terminate();
    worker = null;
    retrying = false;
  }

  function load() {
    if (!hasUpcoming || worker) return;
    retryError = "";
    retrying = true;
    try {
      worker = new Worker(new URL("./simulation.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => {
        if (data.kind === "upcomingMatches") {
          retriedMatches = data.matches;
          stop();
        } else if (data.kind === "error" || data.kind === "upcomingError") {
          retryError = data.message;
          stop();
        }
      };
      worker.onerror = () => {
        retryError = "The match forecast worker stopped.";
        stop();
      };
      worker.postMessage({
        upcomingMatches: true,
        matchesOnly: true,
        snapshot: $state.snapshot(event.snapshot),
        engineUrl: event.engine_url,
        engineHash: event.engine_sha256,
      });
    } catch {
      retryError = "The match forecast worker could not start.";
      stop();
    }
  }

  onDestroy(stop);

  const probability = new Intl.NumberFormat(undefined, {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

  function favorite(match: Match): "Red" | "Blue" | null {
    const margin = match.red.win - match.blue.win;
    return Math.abs(margin) < 0.01 ? null : margin > 0 ? "Red" : "Blue";
  }
</script>

<section id="upcoming-matches" class="forecast-panel" aria-labelledby="upcoming-title">
  <div class="panel-heading">
    <div>
      <h2 id="upcoming-title">Upcoming qualification matches</h2>
      {#if matches?.length}
        <p class="match-note">
          Win odds use the published team ratings. Points show each team’s projected
          scoring contribution before penalties.
        </p>
      {/if}
    </div>
    {#if matches?.length}
      <span class="count-badge">{matches.length} remaining</span>
    {/if}
  </div>

  {#if !schedule}
    <p class="table-note">The qualification schedule hasn’t been published.</p>
  {:else if !hasUpcoming}
    <p class="table-note">All scheduled qualification matches have been played.</p>
  {:else if matches}
    <ol class="match-list">
      {#each matches as match (match.number)}
        {@const favored = favorite(match)}
        <li class="match-row">
          <div class="match-meta">
            <h3>Match {match.number}</h3>
            <span class="favorite">{favored ? `${favored} favored` : "Too close to call"}</span>
            <span class="tie">{probability.format(match.tie)} tie</span>
          </div>
          {#each Object.entries({ Red: match.red, Blue: match.blue }) as [color, alliance] (color)}
            {@const ranked = [...alliance.teams].sort((a, b) => b.points - a.points)}
            <div class="alliance" class:red={color === "Red"} class:blue={color === "Blue"}>
              <div class="alliance-heading">
                <strong>{color}</strong>
                <span>{probability.format(alliance.win)} win</span>
              </div>
              <ul>
                {#each ranked as team, index (team.team)}
                  <li class="match-team">
                    <span>
                      <strong>{team.team}</strong> {event.teams[team.team]}
                      {#if index === 0 && team.points.toFixed(1) !== ranked[1]?.points.toFixed(1)}
                        <small>Lead scorer</small>
                      {/if}
                    </span>
                    <span class="points">{team.points.toFixed(1)} pts</span>
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </li>
      {/each}
    </ol>
  {:else if retrying || !error}
    <p class="table-note" role="status">Calculating match odds on your device…</p>
  {:else}
    <div class="table-note">
      <p role="alert">{error}</p>
      <button class="text-button" onclick={load}>Retry match forecasts</button>
    </div>
  {/if}
</section>

<style>
  section { margin-bottom: 28px; }
  .match-note { color: #616c5d; font-size: 12px; margin-top: 7px; }
  .match-list, .alliance ul { list-style: none; padding: 0; margin: 0; }
  .match-row {
    display: grid;
    grid-template-columns: minmax(110px, 0.55fr) repeat(2, minmax(0, 1fr));
    gap: 14px;
    padding: 14px 24px;
    border-top: 1px solid #e1e3d9;
  }
  .match-meta { align-self: center; }
  .match-meta h3 { font-size: 15px; margin: 0 0 4px; }
  .favorite, .tie { display: block; font-size: 12px; }
  .favorite { font-weight: 700; }
  .tie { color: #616c5d; }
  .alliance { padding: 8px 10px; border-left: 3px solid; min-width: 0; }
  .red { background: #fbefec; border-color: #a34a45; color: #71352f; }
  .blue { background: #edf2fa; border-color: #4b6f9f; color: #324f79; }
  .alliance-heading, .match-team { display: flex; justify-content: space-between; gap: 10px; }
  .alliance-heading { margin-bottom: 5px; font-size: 13px; font-weight: 700; }
  .match-team { font-size: 12px; color: #303931; padding: 3px 0; }
  .match-team small { display: block; font-size: 11px; color: #535e51; }
  .points { flex: none; white-space: nowrap; font-variant-numeric: tabular-nums; }
  @media (max-width: 680px) {
    .match-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 12px; }
    .match-meta { grid-column: 1 / -1; display: flex; gap: 9px; align-items: baseline; flex-wrap: wrap; }
    .match-team { flex-wrap: wrap; gap: 2px 8px; }
  }
</style>
