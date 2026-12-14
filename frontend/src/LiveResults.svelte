<script lang="ts">
  import { onMount } from "svelte";
  import { liveQualifications, qualificationRefreshDelay } from "./live-results";

  let { origin, season, code }: { origin: string; season: number; code: string } = $props();
  type Results = Awaited<ReturnType<ReturnType<typeof liveQualifications>>>;
  let results = $state<Results>(null);
  let stale = $state(false);

  onMount(() => {
    const controller = new AbortController();
    const read = liveQualifications(origin, season, code);
    let busy = false;
    let quietPolls = 0;
    let timer: number | undefined;
    async function refresh() {
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const next = await read(controller.signal);
        quietPolls = next?.revision === results?.revision ? quietPolls + 1 : 0;
        results = next;
        stale = false;
      } catch {
        if (!controller.signal.aborted) {
          stale = true;
          quietPolls++;
        }
      } finally {
        busy = false;
        if (!controller.signal.aborted && document.visibilityState === "visible") {
          timer = window.setTimeout(refresh, qualificationRefreshDelay(quietPolls, results?.complete ?? false));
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
</script>

{#if results}
  <section aria-label="Live qualification results">
    <details>
      <summary>FIRST qualification results · {results.matches.length} of {results.scheduled} available</summary>
      {#if stale}<p role="status">Refresh failed. Showing the last results received.</p>{/if}
      {#if results.matches.length}
        <table aria-label="Official qualification scores">
          <thead><tr><th scope="col">Match</th><th scope="col">Red</th><th scope="col">Blue</th></tr></thead>
          <tbody>
            {#each results.matches as match (match.matchNumber)}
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
  </section>
{/if}

<style>
  section { margin: 1rem auto; width: min(100% - 2rem, 70rem); }
  summary { cursor: pointer; }
  table { width: auto; margin-top: 0.5rem; }
</style>
