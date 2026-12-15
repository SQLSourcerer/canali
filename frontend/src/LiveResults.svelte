<script lang="ts">
  import { onMount } from "svelte";
  import { liveResults, nextRefresh, type Scoreboard } from "./live-results";

  let { origin, season, code, windows = [], onResults }: {
    origin: string; season: number; code: string; onResults: (data: Scoreboard) => void;
    windows?: [number, number][];
  } = $props();
  type Results = Awaited<ReturnType<ReturnType<typeof liveResults>>>;
  let results = $state<Results>(null);
  let stale = $state(false);

  onMount(() => {
    const controller = new AbortController();
    const read = liveResults(origin, season, code);
    let busy = false;
    let quietPolls = 0;
    let timer: number | undefined;
    async function refresh() {
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const next = await read(controller.signal);
        quietPolls = next?.revision === results?.revision ? quietPolls + 1 : 0;
        if (next?.revision !== results?.revision) {
          results = next;
          if (next) onResults(next);
        }
        stale = false;
      } catch {
        if (!controller.signal.aborted) {
          stale = true;
          quietPolls++;
        }
      } finally {
        busy = false;
        if (!controller.signal.aborted && document.visibilityState === "visible") {
          const delay = nextRefresh(windows, Date.now(), quietPolls);
          if (delay !== null) timer = window.setTimeout(refresh, delay);
        }
      }
    }
    function visibilityChanged() {
      window.clearTimeout(timer);
      void refresh();
    }
    void refresh();
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  });
  const actions = { CAPTAIN: "Captain", ACCEPT: "Accepted", DECLINE: "Declined", REMOVE: "Removed" };
  const levels = { PLAYOFF: "Playoff", SEMIFINAL: "Semifinal", FINAL: "Final" };
</script>

{#if results}
  <section aria-label="Live FIRST results">
    <header>
      <strong>FIRST results</strong>
      {#if stale}<span role="status">Refresh failed. Showing the last results received.</span>{/if}
    </header>
    <details>
      <summary>Qualifications <span>{results.scores.length} of {results.matches.length} played</span></summary>
      {#if results.scores.length}
        <table aria-label="Official qualification scores">
          <thead><tr><th>Match</th><th>Red</th><th>Blue</th></tr></thead>
          <tbody>
            {#each results.scores as match (match.matchNumber)}
              <tr>
                <th scope="row">{match.matchNumber}</th>
                <td>{match.scoreRedFinal}</td>
                <td>{match.scoreBlueFinal}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <p>Waiting for the first result.</p>
      {/if}
    </details>
    <details>
      <summary>Rankings <span>{results.rankings.length ? results.rankings.length + " teams" : "Pending"}</span></summary>
      {#if results.rankings.length}
        <table aria-label="FIRST qualification rankings">
          <thead><tr><th>Rank</th><th>Team</th><th>Played</th><th>W–L–T</th></tr></thead>
          <tbody>
            {#each results.rankings as row (row.teamNumber)}
              <tr>
                <th scope="row">{row.rank}</th><td>{row.teamNumber}</td><td>{row.matchesPlayed}</td>
                <td>{row.wins ?? "—"}–{row.losses ?? "—"}–{row.ties ?? "—"}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <p>Waiting for FIRST to publish rankings.</p>
      {/if}
    </details>
    <details>
      <summary>Alliance selection <span>{results.alliances.length ? results.alliances.length + " alliances" : results.selections.length ? "In progress" : "Pending"}</span></summary>
      {#if results.alliances.length}
        <table aria-label="Official alliances">
          <thead><tr><th>Alliance</th><th>Captain</th><th>Picks</th></tr></thead>
          <tbody>
            {#each results.alliances as row (row.number)}
              <tr><th scope="row">{row.number}</th><td>{row.captain ?? "—"}</td><td>{row.picks.join(", ") || "—"}</td></tr>
            {/each}
          </tbody>
        </table>
      {/if}
      {#if results.selections.length}
        <table aria-label="Official selection history">
          <thead><tr><th>Order</th><th>Team</th><th>Action</th></tr></thead>
          <tbody>
            {#each results.selections as row, i (row.index)}
              <tr><th scope="row">{i + 1}</th><td>{row.team}</td><td>{actions[row.result]}</td></tr>
            {/each}
          </tbody>
        </table>
      {:else if !results.alliances.length}
        <p>Waiting for FIRST to publish selections.</p>
      {/if}
    </details>
    <details>
      <summary>Playoffs <span>{results.playoffs.length ? results.playoffs.filter(g => g.scoreRedFinal !== null).length + " of " + results.playoffs.length + " played" : "Pending"}</span></summary>
      {#if results.playoffs.length}
        <table aria-label="Official playoff schedule and scores">
          <thead><tr><th>Series · Match</th><th>Red</th><th>Blue</th></tr></thead>
          <tbody>
            {#each results.playoffs as game}
              <tr>
                <th scope="row">{levels[game.level]} {game.series} · {game.matchNumber}</th>
                <td><b>{game.scoreRedFinal ?? "—"}</b><small>{game.red.join(", ") || "TBD"}</small></td>
                <td><b>{game.scoreBlueFinal ?? "—"}</b><small>{game.blue.join(", ") || "TBD"}</small></td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <p>Waiting for FIRST to publish the playoff schedule.</p>
      {/if}
    </details>
  </section>
{/if}

<style>
  section { margin: 1rem auto; width: min(100% - 2rem, 70rem); display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; }
  header { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 1rem; }
  details { min-width: 0; background: #fff; border: 1px solid #dedfd4; border-radius: 0.6rem; }
  details[open] { grid-column: 1 / -1; }
  summary { cursor: pointer; padding: 0.75rem; font-weight: 600; }
  summary span, small { display: block; font-weight: 400; font-size: 0.85rem; color: #64705e; }
  summary span { padding-left: 1rem; }
  p { margin: 0 1rem 1rem; }
  table { white-space: normal; }
  th, td { padding: 0.5rem; }
  b { color: #202820; }
  @media (max-width: 760px) { section { grid-template-columns: repeat(2, 1fr); } }
</style>
