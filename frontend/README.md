# Canali frontend

Vite + Svelte 5, served as static assets. The app loads a prepared event snapshot and runs the baseline
automatically in a Pyodide Web Worker on the visitor's device. Custom scenarios use the same Python
simulator. Each region's season page lists FIRST competitions with dates, venues, filters, and forecast
input availability. Stable URLs use `/seasons/2025/USPA` and `/events/2025/USPAHAQ1`.

The event header identifies the input snapshot by the last included official match or by alliance selection
before playoffs begin. The timestamp records when those inputs were published.

The event page lists unplayed qualification matches from the loaded snapshot. The baseline browser worker uses
the snapshot's score and penalty model to estimate each alliance's win odds and the chance of a tie. Team
points sum the published scoring components before penalties. New snapshots preserve official match numbers.
Older snapshots use the order of matches in the schedule.

In **Alliance picks**, choose your team and an assumed captain seed. Candidates are ranked by projected pair
points. For later seeds, 1,000 browser simulations estimate which teams will still be available for your first
pick, which will have been chosen, and which will captain earlier alliances. The simulations preserve played
qualifications, reserve your team as captain, and use the event's pick model for earlier alliances.

## Live alliance selection

Open **Live alliance selection** on the event page. After qualifications, the board starts with FIRST’s
official rankings. The publisher checks that all ranks are unique and every team’s match count agrees with
its non-surrogate appearances. Rankings that arrive later can load on the next catalog refresh. An active
invitation or recorded pick keeps its original order until you reset the board.

If official rankings are unavailable, the baseline supplies a calculated order from completed matches.
Check tied ranks against the event standings. Before qualifications finish, you can practice with projected
ranks. For manual entry, supply the first 2N − 1 teams for N alliances to cover every possible captain.

The highest-ranked unpaired team picks next. The board suggests the eligible partner with the highest projected
pair points. Choose any eligible team by number to preview the invitation. Recording an acceptance removes both
teams. A decline keeps the same captain on the clock and prevents another invitation to the declining team,
which can still captain. Undo reverses the last entry.

Enter responses as they happen. The board uses these entries even if FIRST has published pairings.
Entries survive reloads and publication updates in the same browser tab while the
event roster and alliance count stay the same.

The board shows how many projected points the captain gives up relative to the top pick. For the invited
team, it compares accepting with captaining a later alliance. In each comparison, a gap up to 5% of the
higher pair score is close, over 5% through 10% is moderate, and over 10% is large. These thresholds are
rules of thumb. Scouting can help teams decide whether fit or reliability could offset the point gap.

To evaluate a decline, the board assumes each remaining captain takes the highest-scoring eligible partner.
It compares the proposed pair with the pair the invited team could form as captain, flagging when that spot
depends on earlier picks. These estimates use published scoring components before penalties and exclude
scenario edits, playoff matchups, robot compatibility and advancement points.

## Run locally

From the repository root, prepare the synthetic demonstration and shared engine archive:

```powershell
uv run python frontend/prepare.py
cd frontend
npm ci
npm run dev
```

Open the local address printed by Vite. The default event has synthetic team numbers, model coefficients and
published progress, visibly labeled as demonstration data. It is not a calibrated prediction of a real event.
The root Python environment needs the existing project dependencies. Use Node.js 22.18 or later.

## Publish forecast inputs

The publisher reads event metadata and rosters from FIRST and validates prepared snapshots from local disk.
By default it reads `var/worker-forecast/<season>-<event-code>/snapshot.json`. Use `--snapshots` to select a
different directory. The local assembler writes this format before any simulation step. See the
[local assembly instructions](../worker/README.md). The publication label records model assumptions and
historical cutoffs.

```powershell
uv run python frontend/publish.py 2025 --region USPA --label "Historical replay · demo models, uniform priors, no advancement assumptions"
```

Each regional catalog points to content-addressed input JSON and engine archives. Event JSON contains the
snapshot and team names. Events without a prepared snapshot remain listed with unavailable inputs.
The index maps season/region catalogs and event codes so direct event URLs can find the right region.
Re-exporting identical inputs preserves the event URL and timestamp. A failed roster check or invalid
snapshot preserves the previous catalog. Repeat `--region` to publish several regions.

## Automatic static publication

`canali-frontend` serves the app and `canali-data` serves the catalog, input snapshots, and engines. Browser
reads use static assets without invoking a computation Worker or D1. To publish updated local snapshots,
run the publisher with FIRST and Cloudflare deployment credentials:

```powershell
uv run python frontend/publish.py 2025 --region USPA --label "Historical replay · demo models, uniform priors, no advancement assumptions" --watch --deploy --interval-s 60
```

The publisher coalesces changes across regions into one data deployment and skips unchanged cycles.
`--deploy` alone runs one cycle. `--watch` alone refreshes `public/generated/` for local use. Keep the staging
assets and deployment marker together in `var/forecast-publication/`, and use one staging directory for each
deployment. Older content-addressed assets let open pages keep using the inputs they loaded.

Failed cycles leave the hosted publication available. The publisher holds a process lock and backs off from
one minute up to 30 minutes by default, with jitter. It honors longer configured intervals and HTTP
`Retry-After` hints. The next permitted attempt is saved in `var/forecast-publication/retry.json` across
restarts. A successful cycle clears the cooldown. The FIRST client also retains its bounded request retries.

The browser revalidates its regional catalog every 60 seconds while visible and when returning to the tab.
An event page offers **Load update** when the catalog points to a new snapshot. Reloading runs a fresh
baseline for the new inputs. Until then, the current baseline and custom results stay tied to their snapshot.

## Prepare a standalone demonstration

The exporter accepts a frozen snapshot such as the one produced by `worker/assemble_forecast.py`. From
the repository root:

```powershell
uv run python frontend/prepare.py --snapshot var/worker-forecast/2025-USNJCMPPKWY/snapshot.json --name "Parkway Division" --label "Historical replay · sample model coefficients"
```

The exporter validates the snapshot, clears its local season-revision dependency, and bundles the simulator
and rule-pack modules. The index, catalog, snapshot and engine are written to the ignored
`public/generated/` directory. Rebuild after changing inputs or Python code. The archive hash ties a snapshot
to the corresponding simulator.

Engine packaging writes a deterministic, uncompressed `engine-<hash>.tar`. Cloudflare's static `_headers` rule sets
`Content-Encoding: br` and `Content-Type: application/x-tar`, causing Cloudflare to apply HTTP Brotli compression.
The browser decodes the response before JavaScript reads it; the SHA-256 hash covers the decoded TAR bytes,
which Pyodide extracts directly. Vite dev/preview serves the same TAR without HTTP compression. No build-time
encoder, custom server handler or browser decoder is needed. The production delivery path requires a browser
that supports Brotli HTTP decoding. Deployment checks should verify both the wire encoding and decoded hash.

## Deploy

The public deployment is [canali-frontend.mjhanson.workers.dev](https://canali-frontend.mjhanson.workers.dev).

The [FTC-only Worker preview](#ftc-only-worker-preview) has a separate Wrangler configuration.

For a new installation, publish data with `frontend/publish.py --deploy` and use the resulting data URL.
For an upgrade from published forecasts, deploy the browser baseline first. It can read the snapshots in
older event JSON. Then publish the input-only catalogs. Build and deploy the application from `frontend/`:

```powershell
npm ci
npm run check
npm test
$env:VITE_PUBLICATION_BASE_URL = 'https://canali-data.mjhanson.workers.dev'
npm run build
node ../worker/node_modules/wrangler/bin/wrangler.js deploy --config wrangler.toml
```

Use your own data deployment's origin if it differs. `VITE_PUBLICATION_BASE_URL` is a public data origin, never a
private backend URL or credential. Builds with this setting omit `public/`, so the application deployment contains
only compiled client assets and the SPA entry point. It uses a single-page application fallback for event URLs;
the data deployment returns 404 for missing files, without an HTML fallback. With the setting unset, local demos
and standalone builds use `public/generated/` on the same origin.

The deployment is named `canali-frontend`; it has no request handler, backend binding, D1 binding or credentials.
Each data deployment publishes its catalogs, snapshots and browser engine files together so their references stay
consistent, independently of application deployments. Forecast inputs are public. Keep FIRST and Cloudflare
credentials in the publisher's environment and the poller secrets.

## FTC-only Worker preview

`ftc-preview.wrangler.toml` serves the frontend build and sends only `/api/ftc/*` through a JavaScript Worker.
The gateway makes one authenticated request to FIRST on a cache miss and streams the response. It supports the
season event list, paginated event rosters, qualification and playoff hybrid schedules and score breakdowns, and
seated alliances. It caches successful responses for five minutes for the event list and 30 seconds for event data.
Cache hits reduce FIRST traffic within each data center. Each request that reaches the Worker uses the Workers
request quota. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

To try the gateway locally, build the frontend from this directory. Set `FTC_USERNAME` and `FTC_TOKEN` in the
preview's local `.dev.vars` file using the FIRST Events API credentials, then run:

```powershell
npm run build
node ../worker/node_modules/wrangler/bin/wrangler.js dev --config ftc-preview.wrangler.toml
Invoke-RestMethod 'http://127.0.0.1:8787/api/ftc/2025/events'
```

Use a second terminal for the HTTP request. For a hosted preview, set those two values as Wrangler secrets for
the preview configuration. The browser baseline runs from a prepared snapshot. Applying live FIRST updates
to the snapshot requires the score breakdowns and rating inputs used by the simulator.

Cloudflare Workers Free allows 100,000 script requests per day and 10 ms of CPU per request. Static assets
served without invoking the script are free and unlimited. One FTC endpoint polled once per minute for eight
hours uses 480 Worker requests per tab before browser-cache savings. Polling three endpoints at that cadence
would use about 100,000 daily requests across just 70 tabs. Measure hosted gateway CPU and request volume before
putting live refresh on by default. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
[Static Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## Live qualification results from R2

`ftc-poller.wrangler.toml` runs a scheduled Worker once per minute for one configured `FTC_EVENT` in
`season/event-code` format. It reads FIRST's qualification hybrid schedule using the `FTC_USERNAME` and
`FTC_TOKEN` Worker secrets. Browsers read the resulting public JSON directly from the bucket, bypassing
the Worker request path.

Under the event prefix, `manifest.json` gives the scheduled match numbers, the available match numbers,
and any corrections. The first result is stored at `qual/<number>.json`. A corrected result is written to
`qual/revisions/<number>-<sha256>.json`. The Worker writes match files before updating the manifest.
The corrections map records the current revision or `null` for a withdrawn result. If FIRST restores the
original score record, its correction entry is removed. If a match is removed entirely, it disappears from
the manifest. Unchanged polls preserve the current objects.

The browser reads `manifest.json` on every refresh and fetches new or corrected results in bounded
batches. While the tab is visible, it refreshes every minute when results change and backs off to two
and then four minutes after repeated unchanged refreshes. Completed qualifications check the manifest
every five minutes. Returning to the tab triggers an immediate refresh. The live results appear on the
event page. The baseline simulation uses the prepared snapshot.

To host the preview:

1. Enable R2 in Cloudflare and create the Standard bucket named in `ftc-poller.wrangler.toml`.
   Attach a public custom hostname and allow the frontend origin to issue cross-origin GETs.
   For a functional preview without a custom hostname, enable the bucket's development `r2.dev` URL.
   The development URL supports direct reads but does not support Cloudflare CDN caching.
   [Public bucket setup](https://developers.cloudflare.com/r2/buckets/public-buckets/)
   [R2 CORS setup](https://developers.cloudflare.com/r2/buckets/cors/)
2. If using a custom hostname, make `/qual/` JSON paths eligible for caching and honor the objects'
   immutable cache headers for successful responses. Keep 404 responses uncached so clients can retry
   an advertised result if a read fails. The manifest uses a 15-second browser cache lifetime. Avoid
   a longer edge TTL for it.
   [Cache by status code](https://developers.cloudflare.com/cache/how-to/configure-cache-status-code/)
3. Put the two FIRST secrets in the ignored `.dev.vars` file and set `FTC_EVENT` to an event in the frontend
   catalog. Deploy from this directory with
   `node ../worker/node_modules/wrangler/bin/wrangler.js deploy --config ftc-poller.wrangler.toml --secrets-file .dev.vars`.
   Remove the cron trigger when finished testing a historical event.
4. Set `VITE_FTC_MATCH_ORIGIN` to the bucket's public HTTPS origin, set the publication origin as usual,
   and build the frontend. Every event page on that build reads from the bucket automatically.

Verify that the browser fetches no match files before results are available and that the manifest updates
after a revised result. A hosted test should measure the poller's CPU usage against
the Workers Free limit. Qualification results are the current test scope.

## Custom simulations

The first run downloads Pyodide 314.0.7, NumPy, SciPy and Pydantic from the pinned jsDelivr distribution. The page
remains responsive during downloads and computation. Each team-strength adjustment scales that team's scoring components
proportionally between 50% and 150% in steps of 5%. Adjustments accumulate across teams; individual resets restore a
team to 100%, and resetting the scenario clears all adjustments and custom results. Official played results and
unadjusted team ratings remain fixed. The caller chooses
1,000 or 5,000 iterations. Fixed-size exploratory runs report the simulator's standard error rather than promising a
particular convergence tolerance. The random seed stays fixed to support comparisons.

"Improve individual components" adds 0–100 predicted points, including decimals, to selected scoring components after the team's
overall percentage adjustment. It can improve a component whose published rating is zero. Component changes accumulate
across teams and are included in resets, labels and shared links. They affect the existing score, RP and award models;
the models are not refitted. Qualification tiebreaker components still use the score model's season-wide proportions.

The custom table shows changes in average rank, captain probability and event-win probability relative to the baseline forecast. Lower ranks are better; probability changes use percentage points. Editing inputs leaves the last completed
result visible with a notice until another run completes, and its label retains the adjustments used for that run.

"Share these inputs" copies a URL containing the team adjustments and simulation count, with a selectable link if
clipboard access is unavailable. Links identify the exact source snapshot and simulation engine. Opening one loads
the inputs for review after the automatic baseline run. A link for a changed snapshot or engine is rejected
with an explanation; forecasts remain available for browsing. Links share inputs, not computed results, and may stop
working after a publication changes. Scenario links are public and contain no credentials.

## Playoff partner comparisons

Choose a captain, two possible partners and an assumed alliance seed. Each trial simulates the remaining qualification
matches with the event model, keeping played results fixed. For each candidate it reserves the proposed pair, forms
the other alliances from the remaining teams in simulated qualification order using the pick model, inserts the pair
at the chosen seed, then plays the event's full playoff bracket using its score and foul models. The alternative partner
can therefore join an opposing alliance. Published alliance selection is replaced for this hypothetical comparison.

The results estimate winning the playoff, reaching the final and average playoff finish, conditional on that pair
and seed. They do not estimate whether a team becomes a captain, whether the partner is available at its pick, or
advancement and awards. Playoff scores add team ratings; robot-role compatibility and scoring synergy are not modeled.
Opposing alliances can change with the proposed partner. The display retains the exact inputs
used for the last completed run and marks results when the draft changes. The iteration count and all component and
team adjustments apply to both alternatives. "Share this comparison" includes these inputs and the pairing setup.

Comparisons support two-team playoff alliances and snapshots from before any playoff matches were played. Refusing
later snapshots avoids discarding actual playoff results. Both alternatives reuse the same qualification trial and
start their selection/playoff draws with the same per-trial random seed. Each probability reports its Monte Carlo
standard error; small differences can still be noise.

`partner_comparison.py` is included in the immutable browser TAR and runs through the same lazy-loaded Web Worker as
event forecasts. Its counters and RNG state advance in bounded batches. There is no additional server compute or
backend route. It currently obtains qualification trials through the complete event simulator, which also performs
an unused baseline playoff; a shared qualification helper would reduce work if larger comparisons become slow.

The browser uses the same `snapshot.py`, `forecast.advance` and simulator sources as the local tools. It loads Python
when the event page opens and shows progress after each bounded batch. Cancel terminates the
Web Worker, including an in-progress Python call; a later run reloads the runtime. Completed scenarios stay in page
memory and are discarded on reload. Browser memory and speed depend on the device;
mobile performance is not yet characterized. No cross-origin-isolation headers or shared-memory interrupt support are
required. Network access is needed for the first runtime download.

The table supplies the first useful view without a chart dependency. Use TanStack Charts if a later slice adds
rank distributions or rating histories.

## Autonomous LEAVE comparisons

For DECODE events with a published schedule, the autonomous LEAVE panel compares an entered current success rate
with an improved rate for one team. Both rates are assumptions supplied by the visitor; current reliability is not
inferred from EPA. This panel uses published team strengths independently of the generic component adjustments.
It reports expected added points per remaining appearance, paired average qualification ranks and their difference's
Monte Carlo standard error. Remaining matches are sorted by Movement RP probability gain and show alliance points,
Movement RP probability and total RP, including win/tie points. Surrogate appearances are marked and excluded from
the team's ranking score. Played results remain fixed. For a team with no remaining qualification matches,
the page disables the comparison and explains why.

`auto_leave.py` samples robot LEAVE outcomes explicitly (3 points each). Other robots' probabilities are their
leave component EPA divided by 3, clipped to 0–1. It estimates alliance BASE outcomes by interpolating between
adjacent legal totals, 0/5/10/15/30, with the mean equal to the summed base EPA clipped to 0–30. This is a simple
assumed distribution, not a fit to observed robot states. BASE and LEAVE draws are independent. The Movement RP
is awarded by comparing sampled BASE plus LEAVE points with the event tier's rule-pack threshold.
See [DECODE manual section 10.5.4](https://ftc-resources.firstinspires.org/ftc/archive/2026/game/cm-html/DECODE_Competition_Manual_TU32.htm).

Other points use the existing score distribution with leave and base components removed, then the sampled action
points are added back. AUTO tiebreaker points use the remaining autonomous share plus sampled LEAVE points;
BASE is accounted for separately. Other bonus RPs retain their existing models. Every trial shares all other
outcomes, including random ranking tiebreakers, between the two alternatives. Identical rates give identical
results. These comparisons use a different action model from the event baseline, so their current-rate baseline
can differ from it. They estimate qualification impact only; playoff and alliance-selection probabilities are not
part of this comparison. Model assumptions can matter more than the displayed sampling error.

The helper is packaged in the browser TAR and runs in bounded batches through Pyodide. The page permits one
simulation at a time and releases the comparison's runtime on completion or cancellation. This first version has
no shareable LEAVE-scenario links and supports only DECODE.

## Checks

```powershell
npm run check
npm test
npm run build
```

From the repository root, Python publication and D1 export tests can be run with:

```powershell
uv run pytest -c worker/pyproject.toml worker/tests frontend/tests --basetemp var/frontend/test-tmp
```

Model tests check multi-team/component isolation, bounds, URL round trips, snapshot and engine matching, comparison labels,
stable ranking and missing values. Browser verification should include an unchanged 100% scenario, multiple changed
teams, individual and whole-scenario resets, sharing and reopening inputs, stale links, cancellation, another run
after cancellation, and a narrow viewport. Partner tests check reserved teams and seeds, unique alliance membership,
checkpoint continuation, candidate-order invariance and invalid requests. Browser verification also covers component
and partner link round trips and comparison results against the native helper.
After packaging changes, also compare browser results with the native result for an identical snapshot and seed.
Route tests distinguish season, event and unknown URLs. Publication tests check deterministic engine bundles,
matching rosters, missing snapshots and preservation of the existing catalog on failure. D1 export
tests reject obsolete inputs, engines and season dependencies, and withhold unfinished snapshots.
Publication tests cover unchanged exports, deployment deduplication, retry after failure, exclusive publisher locking
and static-only hosting configuration. Browser helper tests cover cache modes and changed or withdrawn snapshot URLs.
