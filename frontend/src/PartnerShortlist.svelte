<script lang="ts">
  import { allianceCount, percent, type PublishedEvent } from "./model";

  type Availability = { available: number; picked: number; captain: number };
  type Forecast = { trials: number; teams: Record<string, Availability[]> };
  type Sort = "points" | "available" | "picked";

  let {
    event, captain = $bindable(), seed = $bindable(), disabled, oninputschange,
  }: {
    event: PublishedEvent;
    captain: string;
    seed: number;
    disabled: boolean;
    oninputschange: () => void;
  } = $props();
  let result = $state<Forecast | null>(null);
  let error = $state("");
  let retry = $state(0);
  let sort = $state<Sort>("points");
  const needsSimulation = $derived(seed > 1);
  const ratings = $derived(Object.entries(event.snapshot.field.predicted).map(([team, components]) => ({
    team,
    points: Object.values(components).reduce((total, points) => total + points, 0),
  })));
  const captainPoints = $derived(ratings.find((row) => row.team === captain)?.points ?? 0);
  const rows = $derived(ratings
    .filter((row) => row.team !== captain)
    .map((row) => ({
      ...row,
      odds: seed === 1 ? { available: 1, picked: 0, captain: 0 } : result?.teams[row.team]?.[seed - 1],
    }))
    .sort((left, right) => {
      const difference = sort === "points" ? 0 : (right.odds?.[sort] ?? 0) - (left.odds?.[sort] ?? 0);
      return difference || right.points - left.points || Number(left.team) - Number(right.team);
    }));

  $effect(() => {
    // Waiting for a later seed avoids loading Python when the captain picks first.
    if (!captain || !needsSimulation) return;
    void retry;
    const chosen = captain;
    const snapshot = $state.snapshot(event.snapshot);
    let worker: Worker | undefined;
    result = null;
    error = "";
    try {
      worker = new Worker(new URL("./simulation.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => {
        if (data.kind === "pickAvailability") {
          result = data.result;
          worker?.terminate();
        } else if (data.kind === "error") {
          error = data.message;
          worker?.terminate();
        }
      };
      worker.onerror = () => {
        error = "The pick forecast worker stopped.";
        worker?.terminate();
      };
      worker.postMessage({
        pickAvailability: Number(chosen),
        snapshot,
        engineUrl: event.engine_url,
        engineHash: event.engine_sha256,
      });
    } catch {
      error = "The pick forecast worker could not start.";
      worker?.terminate();
    }
    return () => worker?.terminate();
  });
</script>

<div class="pick-settings">
  <div>
    <label for="partner-captain">Your team</label>
    <select id="partner-captain" value={captain} {disabled} onchange={(e) => {
      captain = e.currentTarget.value;
      oninputschange();
    }}>
      {#each Object.keys(event.teams) as number (number)}
        <option value={number}>{number} · {event.teams[number]}</option>
      {/each}
    </select>
  </div>
  <div>
    <label for="alliance-seed">Assumed captain seed</label>
    <select id="alliance-seed" value={seed} {disabled} onchange={(e) => {
      seed = Number(e.currentTarget.value);
      oninputschange();
    }}>
      {#each Array.from({ length: allianceCount(event.snapshot) }, (_, i) => i + 1) as option (option)}
        <option value={option}>Seed {option}</option>
      {/each}
    </select>
  </div>
  <div>
    <label for="pick-sort">Sort by</label>
    <select id="pick-sort" bind:value={sort}>
      <option value="points">Projected pair points</option>
      <option value="available">Most likely available</option>
      <option value="picked">Most likely picked earlier</option>
    </select>
  </div>
</div>
<p class="partner-intro">
  Pair points add your team’s and the candidate’s published scoring projections before penalties.
  Availability is for your first pick and accounts for both earlier captains and their picks.
</p>
{#if seed > 1 && error}
  <p class="error-message" role="alert">{error}</p>
  <button class="text-button" onclick={() => retry += 1}>Retry availability forecast</button>
{:else if seed > 1 && !result}
  <p class="progress-message" role="status">Simulating the picks before yours…</p>
{:else if seed > 1 && result}
  <p class="field-note" role="status">{result.trials.toLocaleString()} simulations. The pick model reserves your team at the chosen seed.</p>
{/if}
<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to focus and scroll the table region.) -->
<div class="table-scroll shortlist" role="region" aria-label="Ranked pick candidates" tabindex="0">
  <table>
    <caption class="sr-only">Projected scoring and draft availability by candidate</caption>
    <thead>
      <tr>
        <th scope="col">Candidate</th>
        <th scope="col">Partner pts</th>
        <th scope="col" aria-sort={sort === "points" ? "descending" : undefined}>Pair pts</th>
        <th scope="col" aria-sort={sort === "available" ? "descending" : undefined}>Available</th>
        <th scope="col" aria-sort={sort === "picked" ? "descending" : undefined}>Picked earlier</th>
        <th scope="col">Earlier captain</th>
      </tr>
    </thead>
    <tbody>
      {#each rows as row (row.team)}
        <tr>
          <th scope="row">{row.team}<span class="team-name">{event.teams[row.team]}</span></th>
          <td>{row.points.toFixed(1)}</td>
          <td>{(captainPoints + row.points).toFixed(1)}</td>
          <td>{percent(row.odds?.available ?? null)}</td>
          <td>{percent(row.odds?.picked ?? null)}</td>
          <td>{percent(row.odds?.captain ?? null)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .pick-settings {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 14px;
  }
  .shortlist { max-height: 360px; overflow: auto; margin-top: 14px; border: 1px solid #e1e3d9; }
  thead { position: sticky; top: 0; }
  tbody th { padding: 8px 12px; }
  @media (max-width: 620px) {
    .pick-settings { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pick-settings > :first-child { grid-column: 1 / -1; }
  }
</style>
