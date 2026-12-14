<script lang="ts">
  import { allianceCount, rankedTeams, type Forecast, type PublishedEvent } from "./model";
  import { afterDecline, availableTeams, candidates, comparePairs, invitationAdvice, type Invitation } from "./selection";

  let { event, baseline }: { event: PublishedEvent; baseline: Forecast | null } = $props();
  const count = $derived(allianceCount(event.snapshot));
  const ratings = $derived(Object.fromEntries(Object.entries(event.snapshot.field.predicted)
    .map(([team, components]) => [team, Object.values(components).reduce((sum, pts) => sum + pts, 0)])));
  const teams = $derived(Object.keys(ratings));
  // Even if every captain picks the next team in line, rank 2N−1 is the last possible captain.
  const needed = $derived(2 * count - 1);
  const storageKey = $derived(`selection:${event.season}:${event.code}:${count}:${teams.join(",")}`);
  type Board = { order: string[]; history: Invitation[]; source: "Official" | "Projected" | "Entered" | "Calculated" };
  let storageError = $state(false);
  // New match snapshots must not erase invitations entered at the event.
  function restore(): Board | null {
    try {
      const saved = sessionStorage.getItem(storageKey);
      return saved ? JSON.parse(saved) : null;
    } catch {
      storageError = true;
      return null;
    }
  }
  let savedBoard = $state<Board | null>(restore());
  let manual = $state(false);
  let ranks = $state<string[]>([]);
  let tentative = $state("");
  let resetting = $state(false);
  const projectedOrder = $derived(baseline && rankedTeams(baseline).map(([team]) => team));
  const complete = $derived(event.snapshot.schedule?.stations.length &&
    event.snapshot.schedule.stations.every((_, index) => event.snapshot.progress?.played[index]));
  const automatic = $derived<Board | null>(
    event.official_order ? { order: event.official_order, history: [], source: "Official" }
      : complete && projectedOrder ? { order: projectedOrder, history: [], source: "Calculated" } : null,
  );
  const board = $derived(savedBoard ?? (manual || ranks.length ? null : automatic));
  const history = $derived(board?.history ?? []);
  const seed = $derived(1 + history.filter(entry => entry.accepted).length);
  const pool = $derived(availableTeams(board?.order ?? [], history));
  const captain = $derived(pool[0]);
  const declined = $derived(new Set(history.filter(entry => !entry.accepted).map(entry => entry.partner)));
  const options = $derived(candidates(pool, captain, declined, ratings));
  const partner = $derived(options.includes(tentative) ? tentative : options[0]);
  const alternative = $derived(partner && afterDecline(pool, partner, declined, ratings, seed, count));
  const pair = $derived(ratings[captain] + ratings[partner]);
  const name = (team: string) => `${team} · ${event.teams[team]}`;
  function save(next: Board | null) {
    savedBoard = next;
    tentative = "";
    resetting = false;
    try {
      if (next?.history.length) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      storageError = true;
    }
  }
  function record(accepted: boolean) {
    if (board && partner) save({ ...board, history: [...history, { captain, partner, accepted }] });
  }
</script>

<section id="selection" aria-label="Live alliance selection">
  {#if !count || teams.length < count * 2 || event.snapshot.field.event_type === "FIRST Championship"}
    <p>Live selection needs a two-team alliance bracket and enough teams to fill it.</p>
  {:else if !board}
    <h2>Set the captain order</h2>
    {#if automatic}
      <button class="run-button" onclick={() => { manual = false; ranks = []; save(null); }}>Use {automatic.source.toLowerCase()} ranks</button>
    {:else if complete}
      <p>Official rankings aren’t in this publication yet. The baseline will supply an order from completed matches if available.</p>
    {/if}
    <p>Enter the top {needed} teams in official qualification order. As teams pair off, lower ranks can move up to captain one of {count} alliances.</p>
    {#if ranks.length < needed}
      <label for="rank">Rank {ranks.length + 1} of {needed}</label>
      <select id="rank" onchange={(e) => {
        ranks.push(e.currentTarget.value);
        e.currentTarget.value = "";
      }}>
        <option disabled selected value="">Choose team</option>
        {#each teams.filter(t => !ranks.includes(t)) as team}
          <option value={team}>{name(team)}</option>
        {/each}
      </select>
    {:else}
      <button class="run-button" onclick={() => save({
        order: [...ranks, ...teams.filter(t => !ranks.includes(t))], history: [], source: "Entered",
      })}>Start selection</button>
    {/if}
    {#if ranks.length}
      <p>{ranks.join(" → ")}</p>
      <button class="secondary" onclick={() => ranks.pop()}>Undo last rank</button>
    {:else if projectedOrder && !complete}
      <button class="secondary" onclick={() => projectedOrder && save({
        order: projectedOrder, history: [], source: "Projected",
      })}>Use projected ranks instead</button>
      <p>Forecast order · {projectedOrder.slice(0, needed).join(" → ")}</p>
    {/if}
  {:else}
    <div class="layout">
      <div aria-live="polite">
        {#if seed > count}
          <h2>All {count} alliances complete</h2>
        {:else}
          <p class="eyebrow">Seed {seed} of {count} · {board.source} order</p>
          <h2>Captain {name(captain)}</h2>
          {#if board.source === "Calculated"}
            <p>Based on completed matches. Check tied ranks against FIRST’s standings.</p>
          {/if}
          {#if partner && alternative}
            <p>Top pick <strong>{name(options[0])}</strong> · {(ratings[captain] + ratings[options[0]]).toFixed(1)} pair points</p>
            <label for="invitation">Proposed partner</label>
            <select id="invitation" value={partner} onchange={(e) => {
              // Keep a pending invitation with its captain if updated ranks arrive.
              savedBoard = board;
              tentative = e.currentTarget.value;
            }}>
              {#each options as team (team)}
                <option value={team}>{team} · {(ratings[captain] + ratings[team]).toFixed(1)} pts · {event.teams[team]}</option>
              {/each}
            </select>
            {@const best = comparePairs(pair, ratings[captain] + ratings[options[0]])}
            <p class="tradeoff">
              {#if best.band === "even"}
                <strong>Best projected score</strong>{partner === options[0] ? "" : " · tied with " + options[0]}
              {:else}
                <strong>{best.band === "close" ? "Close alternative" : best.band === "moderate" ? "Moderate trade-off" : "Large trade-off"}</strong>
                · {best.gap.toFixed(1)} pts behind the top pick
              {/if}
            </p>
            <div class="advice">
              {#if alternative.kind === "captain"}
                {@const comparison = comparePairs(pair, alternative.points)}
                <strong>{partner} · {invitationAdvice(comparison, alternative.guaranteed)}</strong>
                <p>Accept with {captain} · {pair.toFixed(1)} pts</p>
                <p>Decline · Projected seed {alternative.seed} with {alternative.pick} · {alternative.points.toFixed(1)} pts</p>
                {#if comparison.gap}
                  <p>{comparison.proposedAhead ? "Accepting" : "Captaining"} leads by {comparison.gap.toFixed(1)} pts.
                    {#if comparison.band === "close"}Either choice is defensible on points.{/if}
                  </p>
                {/if}
                {#if !alternative.guaranteed}
                  <p>Captaincy depends on earlier picks. Declining could leave you out of playoffs.</p>
                {/if}
              {:else if alternative.kind === "unpaired"}
                <strong>{partner} · Accept to secure a spot</strong>
                <p>After declining, you can’t be invited again and aren’t projected to reach a captain spot.</p>
              {:else}
                <strong>{partner} · {pair.toFixed(1)} pts together</strong>
                <p>Too few eligible partners to project the alternative.</p>
              {/if}
            </div>
            <div class="actions">
              <button class="run-button" onclick={() => record(true)}>Record acceptance</button>
              <button class="secondary" onclick={() => record(false)}>Record decline</button>
            </div>
            <details>
              <summary>How close is close?</summary>
              <p>Compare the gap with the higher pair score. Up to 5% is close, over 5% through 10% is moderate, and over 10% is large. These are rules of thumb, not win probabilities.</p>
              <p>Use scouting to judge whether reliability or complementary roles could make up the gap.</p>
            </details>
          {:else}
            <p>No eligible partners remain. Check the invitation history.</p>
          {/if}
        {/if}
      </div>
      <div>
        <div class="actions">
          <h3>Invitations</h3>
          {#if history.length}
            <button class="secondary" onclick={() => board && save({ ...board, history: history.slice(0, -1) })}>Undo last</button>
          {/if}
        </div>
        {#each history as entry, index}
          <div class="entry">
            <strong>{entry.captain} + {entry.partner}</strong>
            {#if entry.accepted}
              Seed {1 + history.slice(0, index).filter(row => row.accepted).length} · {(ratings[entry.captain] + ratings[entry.partner]).toFixed(1)} pts
            {:else}
              Declined
            {/if}
          </div>
        {:else}
          <p>No invitations recorded yet.</p>
        {/each}
        <p>Record each response here as it happens. Picks stay in this tab and update the board immediately.</p>
        <p>Pair points add published scoring projections before penalties. The decline estimate assumes each captain takes the highest-scoring eligible team. Consider fit, reliability and bracket position separately.</p>
        {#if event.official_order && board.order.slice(0, needed).some((team, i) => team !== event.official_order?.[i])}
          <p>FIRST’s rankings differ from this board. Reset to use the official order.</p>
        {/if}
        {#if !history.length}
          {#if savedBoard && automatic}
            <button class="secondary" onclick={() => { manual = false; ranks = []; save(null); }}>Use {automatic.source.toLowerCase()} ranks</button>
          {/if}
          <button class="secondary" onclick={() => { manual = true; ranks = []; save(null); }}>Enter ranks manually</button>
        {:else if resetting}
          <p>Clear all invitations and restart selection?</p>
          <div class="actions">
            <button class="secondary" onclick={() => {
              manual = false;
              ranks = automatic || board?.source !== "Entered" ? [] : board.order.slice(0, needed);
              save(null);
            }}>Clear selection</button>
            <button class="secondary" onclick={() => resetting = false}>Cancel</button>
          </div>
        {:else}
          <button class="secondary" onclick={() => resetting = true}>Reset selection</button>
        {/if}
      </div>
    </div>
  {/if}
  {#if storageError}<p role="alert">Tab storage unavailable. Reloading may lose your entries.</p>{/if}
</section>

<style>
  section { margin: 16px 0; padding: clamp(12px, 3vw, 26px); background: #fcfbf7; border: 1px solid #dcded3; overflow-wrap: anywhere; }
  .layout { display: grid; gap: 24px; }
  @media (min-width: 820px) { .layout { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
  .layout > div { min-width: 0; }
  h2 { font-size: 22px; margin-bottom: 10px; }
  h3 { margin: 0; }
  p { margin: 6px 0; color: #485844; max-width: 60ch; }
  label { display: block; font-weight: 600; margin: 16px 0 6px; }
  select { font-size: 16px; max-width: 34rem; min-width: 0; }
  button, select { min-height: 48px; }
  button { padding: 10px; font-size: 14px; margin: 8px 0; border-radius: 4px; }
  .run-button { width: auto; justify-content: center; }
  .secondary { background: #ebeee4; color: #294831; }
  .actions, .entry { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .actions button { flex: 1; max-width: 15rem; }
  .entry { border-bottom: 1px solid #dcded3; padding: 10px 0; flex-wrap: wrap; }
  summary { cursor: pointer; padding: 12px 0; color: #395633; }
  .tradeoff { margin-top: 10px; }
  .advice { background: #eff3e6; padding: 14px; margin-top: 12px; border-left: 3px solid #44623c; }
  .advice strong { font-size: 17px; }
</style>
