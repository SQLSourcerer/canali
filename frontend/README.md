# Canali frontend

Canali serves the Svelte app, season models, competition records and Python engine as static assets.
A Pyodide Web Worker replays earlier events, calculates ratings and runs baseline and custom simulations
on the visitor's device. Stable URLs use `/seasons/2025/USPA` and `/events/2025/USPAHAQ1`.

The event header shows the last included result and the local calculation time. **Team ratings** lists
component EPA totals and qualification pRidge. EPA includes completed playoffs. pRidge fits qualification
scores against pre-event EPA priors. Forecasts use component EPA. Upcoming matches use the season
score and penalty model to estimate win and tie probabilities.

In **Alliance picks**, choose your team and an assumed captain seed. Candidates are ranked by projected pair
points. For later seeds, 1,000 browser simulations estimate which teams will still be available for your first
pick, which will have been chosen, and which will captain earlier alliances. The simulations preserve played
qualifications, reserve your team as captain, and use the event's pick model for earlier alliances.

## Live alliance selection

Open **Live alliance selection** on the event page. After qualifications, the board starts with FIRST’s
official rankings. The browser checks that all ranks are unique and every team’s match count agrees with
its non-surrogate appearances. Rankings can arrive on a live results or catalog refresh. An active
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

Open the address printed by Vite. The demo is a synthetic 12-team qualifier before scheduling.
Use Node.js 22.18 or later.

## Publish season data

Run from the repository root with FIRST credentials in the warehouse environment.
The 2026–27 Pennsylvania BIOBUZZ forecast uses provisional scoring and ranking point models.
Tiebreaker shares use the first three Pennsylvania qualifiers. Ratings start without prior-season carryover.

```powershell
uv run python frontend/publish.py 2026 --region USPA --models frontend/biobuzz-models.json --label "BIOBUZZ · Pennsylvania results · provisional models"
```

The publisher reads the matching TOML rule pack from `warehouse/rule_packs/`. The model file contains
`season`, `models` (score, RP curves, tiebreaker shares, pick and award models) and a positive
`ridge_lambda`. Supply optional `previous_norm` and `second_norm` maps of team numbers to prior-season
normalized ratings, and an optional `scale` with `season`, `mu`, `sigma` and `rows`. Without these maps,
teams have no prior-season carryover. The engine uses the measured initial scale for a known season
or a provisional scale from past seasons. Fitting and normalization stay offline.

To work offline, add `--archive var/worker-season/2026`. Each event JSON needs FIRST `event`, `teams`,
`schedule` and `scores` payloads. A separate `<code>-scores.json` also works. Include `alliances`
(number, captain and picks), `playoff_schedule`, `playoff_scores`, `rankings`, `awards` and `advancement`
to include those stages. Use one starting-year season per directory.

Repeat `--region` in one invocation to include cross-region history. Each catalog references the
season settings, engine and event files by content hash. The browser replays earlier rated events
in start-date and event-code order. It carries forward ratings, prior partners, judged awards and
known advancement destinations within that history. Missing events can affect forecasts.
Advancement probabilities require a published slot count.

IndexedDB stores each earlier event's contribution under a key that includes the engine, settings
and all preceding event hashes. Corrections invalidate the affected event and everything after it.
If browser storage is unavailable, the browser replays directly from the published records.

## Automatic static publication

`canali-frontend` serves the app. `canali-data` serves the catalogs, records, models and engine.
Add `--deploy` to publish. Refresh this archive after competitions and corrections so future events
include their history. The separate live poller handles the active event. A full archive refresh reads
every selected event, so avoid running it every minute against FIRST.

The publisher coalesces changes across regions into one data deployment and skips unchanged cycles.
`--deploy` alone runs one cycle. `--watch` alone refreshes `public/generated/` for local use. Keep the staging
assets and deployment marker together in `var/forecast-publication/`, and use one staging directory for each
deployment. Older content-addressed assets let open pages keep using the inputs they loaded.

Failed cycles leave the hosted publication available. The publisher holds a process lock and backs off from
one minute up to 30 minutes by default, with jitter. It honors longer configured intervals and HTTP
`Retry-After` hints. The next permitted attempt is saved in `var/forecast-publication/retry.json` across
restarts. A successful cycle clears the cooldown. The FIRST client also retains its bounded request retries.

Visible event pages recheck the regional catalog every minute. Changes to the engine, models,
earlier records or current results trigger a fresh calculation. An active custom run or edited
team strengths defer replacement until **Load update** reloads the page.

Engine packaging writes a deterministic, uncompressed `engine-<hash>.tar`. Cloudflare's static `_headers` rule sets
`Content-Encoding: br` and `Content-Type: application/x-tar`, causing Cloudflare to apply HTTP Brotli compression.
The browser decodes the response before JavaScript reads it; the SHA-256 hash covers the decoded TAR bytes,
which Pyodide extracts directly. Vite dev/preview serves the same TAR without HTTP compression. No build-time
encoder, custom server handler or browser decoder is needed. The production delivery path requires a browser
that supports Brotli HTTP decoding. Deployment checks should verify both the wire encoding and decoded hash.

## Deploy

The public deployment is [canali-frontend.mjhanson.workers.dev](https://canali-frontend.mjhanson.workers.dev).

The [FTC-only Worker preview](#ftc-only-worker-preview) has a separate Wrangler configuration.

Publish the new raw-data catalogs and app together. Old snapshot catalogs are incompatible. Build and deploy the application from `frontend/`:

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
Each data deployment publishes its catalogs, raw records and browser engine files together so their references stay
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
the preview configuration. This diagnostic gateway is independent of the static results feed.

Cloudflare Workers Free allows 100,000 script requests per day and 10 ms of CPU per request. Static assets
served without invoking the script are free and unlimited. One FTC endpoint polled once per minute for eight
hours uses 480 Worker requests per tab before browser-cache savings. Polling three endpoints at that cadence
would use about 100,000 daily requests across just 70 tabs. Measure hosted gateway CPU and request volume before
putting live refresh on by default. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
[Static Assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## Live event results from static assets

Once a minute the scheduled Worker (`canali-ftc-poller`) reads the regional calendar
from `canali-data` through the `CATALOG` service binding. It contacts FIRST only inside a rated
event's polling window. If windows overlap, the Worker rotates between events each minute.
The publisher uses FIRST's start and end dates and venue time zone to generate one window per day.
Polling starts 30 minutes before the first scheduled qualification or at 8 a.m. when no start time
is available. It runs until 7 p.m. or the last scheduled qualification start, whichever is later,
plus 30 minutes for corrections. These times are estimates. The poller cannot detect early finishes
or late playoff extensions. Republish the catalog if FIRST changes dates or times.

During each active minute the poller checks FIRST's qualification schedule.
If matches are scheduled, it also reads the roster, rankings, seated alliances, selection log,
playoff schedule, score breakdowns, awards and advancement data. It spaces requests at least half a second apart. A missing or empty qualification
schedule, a failed request or invalid data leaves the previous publication intact. A 204 or 404
for a later stage means that section is empty.

The poller compares the combined scoreboard with the file on the assets-only site (`canali-results`)
through the `RESULTS` service binding. A change triggers a
[direct upload](https://developers.cloudflare.com/workers/static-assets/direct-upload/)
and deployment. A failed publication is retried on the next poll if the data still differs.

The browser reads `/<season>/<event-code>/manifest.json` once per refresh. The file permits public
cross-origin reads with a 15-second cache lifetime. Expand a section under **FIRST results** to see
qualification scores, team rankings and records, alliance captains and picks, selection history,
or playoff teams and scores. Playoff matches are identified by series and match number.

Verified final rankings can set the captain order when they match the forecast roster. Published
selections leave the user's board intact. Once the full field is seated, the simulator fixes those
alliances and any decided playoff games. A live correction rebuilds the event from its pre-event
ratings. If breakdowns lag scores, the page reports the error and keeps the last valid forecast
until the next change.
The browser reads the latest file on page load and when returning to a tab. During competition
windows it refreshes every minute while results change, then backs off to two and four minutes
when results stay the same. Between days it waits until the next window.

**Use a dedicated results site for one season.** Each deployment includes the season index
(`/<season>/index.json`) and every scoreboard listed in it. The browser uses the index to include
earlier results in later forecasts and invalidate cached ratings after corrections. Keep a single
publisher for this site. Never point it at the app or forecast data deployment.

### Local checks

With the frontend and Worker npm dependencies installed, run these commands from `frontend/`.
The tests simulate FIRST, the results binding and Cloudflare's upload and deployment responses.
Neither the tests nor the dry runs need deployment secrets.

```powershell
node --experimental-strip-types --test tests/live-results.test.ts
node ../worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config results.wrangler.toml
node ../worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config ftc-poller.wrangler.toml
```

### Hosted trial

1. Create the empty results site once with
   `node ../worker/node_modules/wrangler/bin/wrangler.js deploy --config results.wrangler.toml`.
   Running this again resets the site to the bootstrap file.
2. Publish the catalog to `canali-data`. Set `FTC_SEASON` and `FTC_REGION` in `ftc-poller.wrangler.toml`
   to match `/generated/catalogs/<season>/<region>.json`. Check that rated events have
   `poll_windows` in UTC milliseconds and that the results site has an index for that season.
   Start a new season with an empty JSON object in `results-bootstrap/<season>/index.json`. In the ignored
   `.dev.vars.static` file, set `FTC_USERNAME`, `FTC_TOKEN`, `CF_ACCOUNT_ID` and `CF_RESULTS_TOKEN`.
   Use a dedicated Cloudflare API token with Workers Scripts Write permission for the target account.
   Keep these values out of the public build.
3. Deploy the scheduled publisher with
   `node ../worker/node_modules/wrangler/bin/wrangler.js deploy --config ftc-poller.wrangler.toml --secrets-file .dev.vars.static`.
4. Set `VITE_FTC_MATCH_ORIGIN` to the HTTPS origin of `canali-results` when building the frontend.
   Verify the first publication, cross-origin reads, and that unchanged polls create no new versions.
   Measure propagation delay and CPU on changed polls against the
   [Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/).
   Remove the cron trigger after the trial.

## Custom simulations

The first run downloads Pyodide 314.0.7, NumPy, SciPy and Pydantic from the pinned jsDelivr distribution. The page
remains responsive during downloads and computation. Each team-strength adjustment scales that team's scoring components
proportionally between 50% and 150% in steps of 5%. Adjustments accumulate across teams; individual resets restore a
team to 100%, and resetting the scenario clears all adjustments and custom results. Official played results and
unadjusted team ratings remain fixed. The caller chooses
1,000 or 5,000 iterations. Fixed-size exploratory runs report the simulator's standard error rather than promising a
particular convergence tolerance. The random seed stays fixed to support comparisons.

"Improve individual components" adds 0–100 predicted points, including decimals, to selected scoring components after the team's
overall percentage adjustment. It can improve a component whose baseline rating is zero. Component changes accumulate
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
inferred from EPA. This panel uses baseline team strengths independently of the generic component adjustments.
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
Route tests distinguish season, event and unknown URLs. Publication tests check raw records, deterministic engine bundles, unchanged exports,
deployment retries, publisher locking and static hosting. Replay tests cover cached history,
corrections, playoff ratings, selection and advancement.
