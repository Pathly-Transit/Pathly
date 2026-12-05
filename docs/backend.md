# Pathly backend

How the Cloud Functions in `firebase/functions/` get their transit data, and how to deploy and operate them. For setting up and running the app locally, see the [README](../README.md).

## Transit timetable indexes

The Functions read each agency's static GTFS feed from `firebase/functions/static_data/<agency>/`. Scanning the full `stop_times.txt` files on every cold start made the first nearby search take about 18 seconds. A build step therefore prepares small per-route stop-times and route-geometry files, plus a stop-to-routes index, under `static_data/<agency>/derived/`. The same step writes `routing.bin`, the agency's whole timetable in a compact form for the trip planner (see [Trip planning](#trip-planning)). These files are generated and not committed. A subway line's geometry is the way it usually runs by day (a file that says so has `usualService`; an older one is computed afresh), with the stops it makes otherwise (late at night, on other branches) in `branches`.

```sh
npm --prefix firebase/functions run build:gtfs
```

- Deploys run this step automatically (`firebase.json` predeploy). The deploy stops if any agency's index is missing or out of date. The raw `stop_times.txt` files are not uploaded.
- Re-run it after replacing any agency's static feed. It skips unchanged agencies.
- Without the index, as on a fresh checkout, the Functions still work locally by scanning the CSVs, just more slowly. `npm run functions:test` builds the index and checks that it matches the CSVs.
- The daily static GTFS refresh (below) builds the same files for each snapshot it publishes. Deployed instances keep using prepared indexes after a newer feed replaces the bundled one.

## Walking-graph tiles

Nearby picks the stop that is closest on foot, and trips draw their walks, using a pedestrian street graph under `firebase/functions/static_data/walking/`. The graph is built from OpenStreetMap's pedestrian network (sidewalks, crossings, stairs, and park and campus paths) for New York, New Jersey, Connecticut, Pennsylvania, and Delaware, from Geofabrik's state extracts that `npm run map:download` fetches into `osm-pbf/`. OpenStreetMap's license asks for a credit wherever the walks show; the map's © chip (MapCredit) and Settings → About carry it. Without the extracts the build falls back to the public sources (Census TIGER/Line streets, New York City's paths and sidewalks, USGS trails), which are accurate in the city but miss most campus and suburban paths. Walks keep to the sidewalk and cross at corners: where OpenStreetMap maps a street's sidewalks as their own ways, walking down the middle of the street costs three times its length, and crossings cost more without a traffic signal (more again unmarked, and the wider the street the more). The real meters still set walk times. The graph is gitignored, so a fresh checkout has none. Without it, Nearby falls back to straight-line distance. **Deploys fail until the tiles exist and the app's map shows every credit the graph needs** (`build-walking-tiles.js --check` runs on predeploy).

1. From the repository root, fetch the map's sources into a folder outside the repo (README, Base map): `npm run map:download -- ../map-data`.
2. Build the tiles. This needs about 12 GB of memory:

   ```sh
   npm --prefix firebase/functions run build:walking -- ../../map-data
   ```

   The path is relative to `firebase/functions`, or give an absolute one.

Streets change slowly, so rebuilding every few months, with the base map, is enough.

## Trip planning

Route Results gets transit itineraries from the `planTrip` Cloud Function, which runs Pathly's own planner on the agencies' published timetables. No outside routing service is called, so a plan costs nothing per request. (Earlier versions called the Google Routes API; that API no longer needs to be enabled for planning.)

- **How a trip is planned:**
  - `transitNetwork.ts` merges every agency's `routing.bin` (see [Transit timetable indexes](#transit-timetable-indexes)) into one network.
  - `transitRouter.ts` searches it with RAPTOR, a round-based transit routing algorithm. One search finds the fastest trip for each number of rides, up to five transfers.
  - `tripPlanner.ts` adds the walks at each end and between stops and finds alternatives two ways: searches that keep every line worth starting or ending on, and searches that leave out the best trips' lines. It returns up to seven itineraries, different lines before other departures of the same ones. Lines that board and get off at the same places with mostly the same stops and about the same ride (`similarRides.ts`: the R and W, the S59 and S79) are one itinerary whose ride lists the others as `alternatives`, each with its own stops and departures.
- **Walks:** the planner looks for stops within 1.3 km of each end, and within 2.6 km where fewer than four lines are nearby. With "less walking" on, the limits are 700 m and 1.3 km. Walks between stops are estimated first, then checked against the walking graph (see [Walking-graph tiles](#walking-graph-tiles)) before a trip is offered.
- **Time:** within a plan, a search whose walks still hold is reused, and walks found for one plan stay for the next on that server. `trip_planner_searched` logs where the time went (searches run and reused, `searchMs`, `accessMs`, `walksMs`).
- **Cold starts:** a new instance loads every agency's routing timetable and builds the network before its first plan. It reads them all from one file, the planner pack (`firebase/functions/src/plannerPack.ts`, saved by the nightly refresh); an agency whose entry isn't from the published snapshot is hydrated instead. Before the pack, on one CPU this took over a minute and hit the 60-second limit, so `planTrip` runs with 2 CPUs, 4 GiB of memory and a 300-second timeout, and the app waits up to 5 minutes. Each build logs `trip_planner_network_built` with the agencies, how many came from the pack (`packed`), the time spent getting them (`prepareMs`) and the time spent building (`ms`). Each plan logs `trip_planned` with its ready, planning, live-check and plan-around times.
- **A missing timetable:** if an agency's timetable can't be read, the network keeps that agency's last working version, logs `trip_planner_timetable_failed`, and tries again a few seconds later. An instance without prepared files builds each bundled feed's timetable in memory instead. The city buses always need prepared files.
- **Cheapest and Simple:** `preference: 'cheapest'` and `'transfers'` search again for their own trips instead of sorting the fastest ones. Cheapest (`cheapestTrips.ts`) plans without the systems that charge a separate fare (LIRR, Metro-North, PATH, NYC Ferry, express buses) and over cheaper LIRR zones, up to 2.5 times as long as the fastest trip. It offers a dearer trip only when it arrives sooner.
- **Filters:** `maxTransfers`, `maxWalkMinutes`, `expressBus: false` and `stepFree: true` limit the search itself. Step-free trips board and get off only at stops in `accessibleStops.ts` (a stop with no known access counts as not step-free). It does not check elevator outages.
- **Places:** an endpoint sent with coordinates is used as is. One sent with only a place ID is located through Places API (New), using the `GOOGLE_MAPS_API_KEY` secret. This is the only Google call planning makes. A failed lookup logs `trip_planning_place_unavailable`.
- **Live status:** after planning, each itinerary is checked against the live feeds, within a 2.5-second budget.
- **Fares:** `firebase/functions/src/tripFares.ts` computes the fare for every itinerary from the agencies' published 2026 fares (the LIRR zone chart, PATH's single ride with its increases through 2029, flat bus fares, and transfer rules); Metro-North's zone charts are in `metroNorthFares.ts`. Update those tables when fares change. A Metro-North ride between two of its lines by way of Manhattan has no published fare, so its trip shows none.
- **Transfer badges:** `getRouteTransfers` (`gtfsDiscovery.ts`) lists a line only at the route's stop nearest to where it calls (a station's nearest entrance, where known), and subway lines only between stations `subwayTransfers.json` joins (the MTA feed's `transfers.txt`).
- **Limits:** each rider can request 20 plans per minute, and the app caches plans for 2 minutes.
- If planning fails, the function logs `trip_planning_unavailable` with the reason, and the app shows that trips couldn't be loaded.

## Live data sources

- **Real-time vehicles and departures:** each agency's GTFS-RT feed. Metro-North and LIRR use their MTA railroad feeds; the MTA Bus Time, Swiftly, and NYC Ferry feeds serve their configured agencies. PATH uses a community GTFS-RT feed (path.transitdata.nyc, built on the Port Authority's RidePATH arrivals; PATH publishes no official one). Agencies without a live feed, such as the Staten Island Ferry, show timetable departures only.
- **Subway train positions:** the MTA subway feed has no GPS, so `estimatedPositions.ts` places each train by the stop it reports and its predicted arrival, marked `estimated`. Estimated positions are never used to detect which train a rider is on.
- **Service alerts:** MTA's public GTFS-RT alerts feed (subway, city buses, LIRR, and Metro-North). PATH has no alerts feed. Route detail lists these alerts under the departure times. If the alerts feed fails, the route shows no alerts instead of failing.

## Secrets

In production, the Functions read backend credentials from Firebase Secret Manager:

```sh
firebase functions:secrets:set GOOGLE_MAPS_API_KEY
firebase functions:secrets:set SWIFTLY_API_KEY        # NICE Bus and Suffolk County Transit real-time feeds
firebase functions:secrets:set MTA_BUS_TIME_API_KEY   # MTA Bus Time real-time feed for NYC city buses
```

When a live-feed key isn't set, its routes show timetable departures only.

For the local Functions emulator only, copy `firebase/functions/.secret.local.example` to `firebase/functions/.secret.local` and fill in the values.

Keep provider quotas and billing alerts enabled. The deployed per-user rate limiter uses an atomic Firestore transaction, so cold starts and horizontal scaling can't multiply a user's limit. A bounded in-process bucket rejects obvious bursts before that shared check.

Don't create or share Firebase Admin service-account JSON keys for routine development. Cloud Functions uses dedicated managed runtime identities. Developers should use `firebase login` for the CLI, and user Application Default Credentials where ADC is actually required.

## Static GTFS refresh

Every day at 04:00 `America/New_York`, the deployed backend refreshes the official static GTFS feeds for every agency: Metro-North, LIRR, subway, NICE Bus, Suffolk County Transit, MTA city buses (five boroughs and MTA Bus Company), NYC Ferry, the Staten Island Ferry, and PATH. A successful run works like this:

1. It validates the full feed.
2. It uploads an immutable ZIP to `gtfs/v1/<agency>/versions/<archive-sha256>.zip`.
3. It switches `gtfs/v1/<agency>/current.json` using a Cloud Storage generation precondition.

Feeds that are invalid, expired, rolled back, or incompatible leave the last published snapshot untouched. If a repacked ZIP's runtime CSVs are unchanged, only the trusted source watermark advances, so instances don't rehydrate.

Each snapshot also gets a prepared-index archive at `gtfs/v1/<agency>/derived/<version>-v<format>.zip`, holding the timetable indexes above built from that snapshot. A snapshot that lacks a current prepared-index archive gets one on the next run, without a new version. If the archive can't be built or verified, the snapshot is still published and instances scan its raw files (`gtfs_snapshot_derived_failed` / `gtfs_snapshot_derived_unavailable`).

The city bus and ferry agencies are too large to copy into every instance, so their prepared timetable is split. A small core archive holds the indexes and `route-files.json`, and each route gets its own object under `gtfs/v1/<agency>/derived/<version>/<format>/`. Instances fetch and verify a route's object the first time they need it. These agencies have no bundled copy, so each one is skipped until its first snapshot is published.

The Staten Island Ferry's feed leaves `direction_id` blank, so the refresh fills in each trip's direction from its first and last stops before publishing.

Some feeds are reshaped before they're validated (`gtfsTransforms.ts`). PATH's timetable names platforms while its live feed names stations, so each platform becomes its parent station. To refresh a committed copy by hand, download the agency's `staticFeedUrl` and run `node scripts/import-static-feed.js <agency> <zip>` after `npm run build`.

PATH's published feed (Trillium's copy of the Port Authority's) ended its service on 2026-06-01, and no newer one was published as of 2026-11-18. The refresh rejects it as expired, so PATH shows its stations, lines and live arrivals but no timetable times until a new feed appears.

**Retention.** Once the version a publication replaced has been current for a day, the publication deletes the version from two publications back: its ZIP, prepared archive, and route files. The two live versions are never touched. Deletion is by name from the manifests, so the writer needs no list permission. Logs show `gtfs_snapshot_retired`, or `gtfs_snapshot_retire_failed` with the reason.

**Saved indexes.** After the feeds, the refresh saves `gtfs/v1/lines.json` (the line list), `gtfs/v1/nearby/` (nearby search and opening a line), `gtfs/v1/stops.json` (stop search), `gtfs/v1/map-lines/` (the map layers) and `gtfs/v1/route-shapes/` (each route's line, stops and transfers, saved again only when a snapshot changes) and `gtfs/v1/planner.bin` (the planner pack), so a cold instance answers from a small file. Logs show `stop_search_index_saved`, or `stop_search_index_failed` with the reason. Without a readable index, stop search loads every timetable instead. Logs also show `planner_pack_saved` (or `planner_pack_save_failed`) and `route_shapes_saved`. Bump `STOP_SEARCH_INDEX_FORMAT`, `ROUTE_SHAPES_FORMAT` or `PLANNER_PACK_FORMAT` when what they store changes. Route shapes as old as `ROUTE_SHAPES_OLDEST_FORMAT` are served until the refresh saves them again, so raise that only when older files can't be read.

**Keeping servers warm.** Cloud Run shuts an idle server down after about 15 minutes and doesn't bill one that's idle. Every 5 minutes except from 1 to 5 am, the scheduled `keepServersWarm` (`keepWarm.ts`) calls each function a rider waits on (`KEPT_WARM` in `index.ts`), with its service account's Google identity token in place of a rider's sign-in. A server just started loads what it needs then; the trip planner also plans two practice trips. `keep_warm_failed` logs a call that failed. It's a head start, not a promise: a second rider at the same moment can still start a new server, and Cloud Run may shut one down early. The app also warms the planner as it opens, and again after 10 minutes away.

**Live detours.** The subway's detours are worked out on request from the stops its trains make (`liveDetours.ts`). For buses and commuter rail, the scheduled `trackLiveDetours` (`liveDetourTracker.ts`) runs every minute. It reads each agency's live feeds once, follows vehicles that leave their line, and reads detours off that (`gpsDetours.ts`). A detour needs two vehicles off the line around the same stretch, or one that went a good way around and came back. Stops that two or more trip updates mark skipped count too. Each agency's state and detours are saved in the Firestore document `liveDetours/{agencyId}`. Route status, trip plans and `getLineDetours` read from there, and ignore a save more than 5 minutes old. Ferries aren't tracked. `live_detours_partial` logs agencies that couldn't be checked; it's a warning, not something to alert on.

**Hydration.** Callables check the manifest at most once every five minutes. They hydrate a verified version into ephemeral `/tmp` and keep the last good version for that warm instance. If Storage is unavailable, a cold instance falls back to the GTFS files bundled with the deployment.

### Production setup for `pathly-b7f0f`

1. Keep the project on the Blaze plan. Initialize Firestore and the default Firebase Storage bucket, and keep Storage Public Access Prevention enabled. Client rules deny access to GTFS objects and to the `_pathlyCallableRateLimits` collection; only Admin SDK identities use them.
2. Create `pathly-callable-runtime@pathly-b7f0f.iam.gserviceaccount.com` and `pathly-gtfs-writer@pathly-b7f0f.iam.gserviceaccount.com`. Don't create JSON keys for either.
3. Grant these roles:
   - On the Storage bucket, grant the callable identity **Storage Object Viewer** and the writer identity **Storage Object User**. Add IAM Conditions that restrict both grants to object names under `gtfs/v1/`.
   - At the project level, grant the callable identity **Cloud Datastore User** (for the shared limiter) and Secret Manager access to the declared secrets.
   - Give the deployer `iam.serviceAccounts.actAs` on both identities.

   Don't give the default compute identity broad write access to the bucket. Remove any temporary grant only after this deployment is verified.
4. Enable Firestore TTL for collection group `_pathlyCallableRateLimits`, field `expiresAt`. Rate-limit documents contain only hashes and expire 24 hours after their last successful use.
5. Enable the Cloud Scheduler API. The Functions deployment manages the `firebase-schedule-refreshGtfsStaticData-us-central1` job; don't edit or delete it by hand.
6. Build the walking-graph tiles (see above).
7. Run `npx --yes firebase-tools@15.32.1 login`, then `npm run deploy:backend`. The repository scripts pin a Firebase CLI version that supports the Node 24 Functions runtime.

### Verifying the refresh after a deploy

1. The deploy scripts start the refresh themselves (`scripts/refresh-timetables.mjs`, with the Google Cloud CLI signed in), so saved files match the new code without waiting for the night's run. If it says it couldn't, force-run the managed Scheduler job once (Cloud Scheduler console → the job → **Force run**). Skipping this after a format change leaves line pages and trip plans slow until the next refresh.
2. Confirm that each agency has a `current.json` and that the ZIP it references exists.
3. Check the logs:

   ```sh
   npx --yes firebase-tools@15.32.1 functions:log --only refreshGtfsStaticData
   ```

   Each agency should log one `gtfs_snapshot_published` (or `gtfs_snapshot_unchanged`) event, with no `gtfs_refresh_failed`. If the deploy changed the prepared-index format, each agency should also log `gtfs_snapshot_derived_backfilled`.
4. Run the job a second time and confirm that every agency logs unchanged.
5. Wait up to five minutes, use the signed-in nearby-transit flow, and confirm a `gtfs_snapshot_hydrated` event (with `prepared: true`) for each agency.

Set up alerts on `gtfs_refresh_failed`, `gtfs_snapshot_fallback`, `gtfs_snapshot_derived_failed`, and `gtfs_service_expiring`. `gtfs_service_expiring` is logged only when a feed has 3 days of service or fewer left, which means the agency has stopped extending it. Also alert if no complete refresh (`gtfs_refresh_completed`) succeeds within 26 hours.

A single slow cold start can log up to one `gtfs_snapshot_fallback` per agency and then recover by itself. So the fallback alert uses the `pathly_gtfs_snapshot_fallback` log-based metric and fires only when there are more than 8 events across all functions in an hour.

The refresh keeps immutable ZIP history instead of deleting archives during publication. That keeps content rollback and A-to-B-to-A reuse safe. Don't apply a blanket lifecycle rule that could remove an archive a live manifest references. If you ever need to clean up by hand, pause the scheduler first, and keep every current and previous archive that a manifest references.

## App Check rollout

**Web.** Create a score-based reCAPTCHA Enterprise key restricted to the production domains. Register it against the Firebase web app under App Check, and set its public site key as `EXPO_PUBLIC_FIREBASE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY`. Register the generated localhost debug token privately in the Firebase console.

**Native.** iOS and Android need a custom native provider before App Check can be enforced:

1. Register both native Firebase apps.
2. Configure App Attest/DeviceCheck and Play Integrity.
3. Use private debug tokens in development builds.

Native currently calls Functions through the Firebase JavaScript SDK. The native token must therefore be bridged through a JS SDK `CustomProvider`, or native Functions calls must migrate to RNFirebase. Registering providers in the Firebase console isn't enough on its own.

**Enforcement.** Every callable Function already requires Firebase Authentication and has App Check enforcement ready to turn on:

- `geocodeAddress` enforces App Check now, because it is billable and has no current client caller.
- The active transit callables keep `enforceTransitAppCheck=false` in `firebase/functions/src/index.ts` while rollout metrics are monitored. Once released web and native builds show valid App Check traffic, change that value to `true` and redeploy.
