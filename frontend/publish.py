"""Publish a region's FIRST catalog and raw competition records as static assets."""

import argparse
import json
import logging
import math
import random
import re
import subprocess
import time
from contextlib import nullcontext, suppress
from datetime import UTC, date, datetime, timedelta
from datetime import time as local_time
from email.utils import parsedate_to_datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
from prepare import OUTPUT, REPO, asset, build_engine, catalog_path, write_catalog, write_json
from static_publish import STATE, deploy_if_changed, prepare_site, publication_lock

EVENT_TYPES = {
    "0": "Non-Advancement",
    "1": "League Meet",
    "2": "Qualifier",
    "3": "League Tournament",
    "4": "Championship",
    "6": "FIRST Championship",
    "7": "Super Qualifier",
    "10": "Off-Season",
    "17": "Premier",
}


def retry_delay(failures, interval_s, error):
    cap = max(1800, interval_s)
    ceiling = min(max(60, interval_s) * 2 ** min(failures - 1, 10), cap)
    delay = random.uniform(max(interval_s, ceiling * 0.8), ceiling)
    if isinstance(error, httpx.HTTPStatusError):
        retry_after = error.response.headers.get("Retry-After")
        if retry_after:
            try:
                seconds = float(retry_after)
            except ValueError:
                try:
                    seconds = parsedate_to_datetime(retry_after).timestamp() - time.time()
                except (ValueError, TypeError, OverflowError):
                    seconds = 0
            if math.isfinite(seconds):
                delay = max(delay, seconds)
    return delay


def metadata_for(event, season, label):
    return {
        "code": event["code"],
        "season": season,
        "name": event["name"].strip(),
        "date_start": event["dateStart"].split("T")[0],
        "date_end": (event.get("dateEnd") or event["dateStart"]).split("T")[0],
        "city": (event.get("city") or "").strip(),
        "venue": (event.get("venue") or "").strip(),
        "type": EVENT_TYPES[str(event["type"])],
        "label": label,
        "source_url": f"https://ftc-events.firstinspires.org/{season}/{event['code']}",
    }


def polling_windows(event, schedule):
    """One window per competition day. FIRST's published match times are venue-local."""
    if not event.get("timezone"):
        return []
    zone = ZoneInfo(event["timezone"])
    day = date.fromisoformat(event["dateStart"][:10])
    last = date.fromisoformat((event.get("dateEnd") or event["dateStart"])[:10])
    starts = []
    for row in schedule:
        if row.get("startTime"):
            start = datetime.fromisoformat(row["startTime"])
            starts.append(start.astimezone(zone) if start.tzinfo else start.replace(tzinfo=zone))
    windows = []
    while day <= last:
        today = [t for t in starts if t.date() == day]
        opening = min(today) - timedelta(minutes=30) if today else datetime.combine(day, local_time(8), zone)
        closing = max([datetime.combine(day, local_time(19), zone), *today])
        windows.append([int(opening.timestamp()) * 1000, int((closing + timedelta(minutes=30)).timestamp()) * 1000])
        day += timedelta(days=1)
    return windows


def fetch_event(first, season, event):
    code = event["code"]

    def get(method, *args):
        response = method(season, code, *args)
        if response.status in (204, 404):
            return {}
        if response.status != 200:
            raise ValueError(f"FIRST {method.__name__} failed for {code}: {response.status}")
        return response.data or {}

    def rows(data, key):
        return data.get(key) or data.get(key[0].upper() + key[1:]) or []

    teams = rows(get(first.event_teams), "teams")
    if len(teams) < 4:
        return None
    schedule = rows(get(first.hybrid_schedule, "qual"), "schedule")
    source = {
        "event": event,
        "teams": {"teams": teams},
        "schedule": {"schedule": schedule},
        "scores": {"matchScores": []},
    }
    if not schedule:
        return source
    source["scores"]["matchScores"] = rows(get(first.scores, "qual"), "matchScores")
    source["rankings"] = rows(get(first.rankings), "rankings")
    source["awards"] = rows(get(first.awards), "awards")
    source["alliances"] = [
        {
            "number": a["number"],
            "captain": (a.get("captain") or {}).get("teamNumber"),
            "picks": [a[k]["teamNumber"] for k in ("round1", "round2", "round3") if (a.get(k) or {}).get("teamNumber")],
        }
        for a in rows(get(first.alliances), "alliances")
    ]
    source["playoff_schedule"] = {"schedule": rows(get(first.hybrid_schedule, "playoff"), "schedule")}
    source["playoff_scores"] = {"matchScores": rows(get(first.scores, "playoff"), "matchScores")}
    if season >= 2025:
        source["advancement"] = get(first.advancement_slots)
        source["advancement_points"] = get(first.advancement_points)
    return source


def public_source(source):
    # Only public competition fields are distributed. Never upload a complete API client response or credentials.
    event = source["event"]
    rows = source["teams"]["teams"]
    return {
        "event": {k: event[k] for k in ("code", "dateStart", "typeName", "eventId")},
        "teams": {
            "teams": [{k: row.get(k) for k in ("teamNumber", "nameShort", "city", "rookieYear")} for row in rows]
        },
        **{
            k: source[k]
            for k in (
                "schedule",
                "scores",
                "rankings",
                "alliances",
                "playoff_schedule",
                "playoff_scores",
                "awards",
                "advancement",
                "advancement_points",
            )
            if k in source
        },
    }


def season_settings(models, season):
    from season import Config
    from snapshot import ModelsInput

    from warehouse.rules.model import RulePack

    settings = json.loads(models.read_text(encoding="utf-8"))
    if settings.get("season") != season:
        raise ValueError("Model season differs from catalog")
    packs = list((REPO / "warehouse/rule_packs").glob(f"{season}_*.toml"))
    if len(packs) != 1:
        raise ValueError("Expected one season rule pack")
    pack = RulePack.from_file(packs[0])
    if pack.season != season or not settings.get("ridge_lambda", 0) > 0:
        raise ValueError("Check the season rule pack and positive ridge penalty")
    config = Config(rule_pack=pack, **{k: settings[k] for k in ("previous_norm", "second_norm") if k in settings})
    return pack, {
        **config.model_dump(mode="json", exclude_unset=True),
        "models": ModelsInput.model_validate(settings["models"]).model_dump(mode="json"),
        "ridge_lambda": settings["ridge_lambda"],
        **({"scale": settings["scale"]} if "scale" in settings else {}),
    }


def export_catalog(events, season, *, region, label, first, models, engine, output=OUTPUT, sources=None, regions=None):
    from season import prepare

    from warehouse.tier import tier_for

    pack, settings = season_settings(models, season)
    settings_url = asset(output, "season", settings)
    path = catalog_path(output, season, region)
    previous = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    catalog, history = [], []
    if sources is None:
        sources = {}
    for event in sorted(events, key=lambda e: (e["dateStart"][:10], e["code"])):
        if event.get("regionCode") not in (regions or [region]) or str(event["type"]) not in EVENT_TYPES:
            continue
        metadata = metadata_for(event, season, label)
        code = event["code"]
        if re.fullmatch(r"[A-Za-z0-9_-]{1,50}", code) is None:
            raise ValueError("invalid FIRST event code")
        rated = tier_for(event.get("typeName")) and not event.get("remote") and not event.get("hybrid")
        if rated and code not in sources and first is not None:
            sources[code] = fetch_event(first, season, event)
        source = sources.get(code) if rated else None
        entry = {**metadata, "status": "unpublished", "forecast_url": None}
        entry["event_id"] = event["eventId"] if rated else None
        if source:
            raw = public_source(source)
            if raw["event"]["dateStart"] != event["dateStart"]:
                raise ValueError("Source event date differs from catalog")
            prepared = prepare({k: raw[k] for k in ("event", "teams", "schedule", "scores")}, code, pack)
            url = asset(output, "event", raw)
            played = sum(m.red_score is not None for m in prepared.matches)
            entry.update(forecast_url=url, status="complete", played=played, scheduled=len(prepared.matches))
            if played:
                history.append({"key": prepared.key, "url": url})
        if event["regionCode"] == region:
            schedule = source["schedule"]["schedule"] if source else []
            entry["poll_windows"] = polling_windows(event, schedule)
            catalog.append(entry)
    if not catalog:
        raise ValueError("no matching competition events; existing catalog was not replaced")
    for entry in catalog:
        write_json(output / "polling" / str(season) / f"{entry['code']}.json", entry["poll_windows"])
    document = {
        "season": season,
        "region": region,
        "region_name": "Pennsylvania" if region == "USPA" else region,
        "published_at": datetime.now(UTC).isoformat(),
        "events": catalog,
        "replay": {**engine, "settings_url": settings_url, "history": history},
    }
    if previous and {k: v for k, v in previous.items() if k != "published_at"} == {
        k: v for k, v in document.items() if k != "published_at"
    }:
        document["published_at"] = previous["published_at"]
    write_catalog(document, output)
    return document


def archive_sources(directory):
    sources = {}
    for path in sorted(directory.glob("*.json")):
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or not {"event", "teams", "schedule"} <= raw.keys():
            continue
        code = raw["event"]["code"]
        if code in sources:
            raise ValueError(f"Duplicate archive event {code}")
        if "scores" not in raw:
            raw["scores"] = json.loads(path.with_name(f"{code}-scores.json").read_text(encoding="utf-8"))
        sources[code] = raw
    return sources


def run_publisher(args):
    from warehouse.ingest.client import FtcEventsClient

    with publication_lock(STATE / "publisher.lock"):
        retry_path = STATE / "retry.json"
        retry = json.loads(retry_path.read_text(encoding="utf-8")) if retry_path.exists() else {}
        output = prepare_site(STATE / "site") if args.deploy else OUTPUT
        engine = build_engine(output)
        with nullcontext(None) if args.archive else FtcEventsClient() as first:
            while True:
                remaining = retry.get("retry_at", 0) - time.time()
                if remaining > 0:
                    if not args.watch:
                        logging.warning("Publication deferred for %.0fs after an earlier failure", remaining)
                        return
                    time.sleep(remaining)
                try:
                    if first is None:
                        sources = archive_sources(args.archive)
                        events = [s["event"] for s in sources.values()]
                    else:
                        sources = {}
                        response = first.season_events(args.season)
                        if response.status != 200:
                            raise ValueError("FIRST event catalog unavailable")
                        events = response.data["events"]
                    total = 0
                    for region in args.region:
                        catalog = export_catalog(
                            events,
                            args.season,
                            region=region,
                            label=args.label,
                            first=first,
                            models=args.models,
                            sources=sources,
                            regions=args.region,
                            engine=engine,
                            output=output,
                        )
                        total += len(catalog["events"])
                    if args.deploy:
                        changed = deploy_if_changed(STATE / "site", STATE / "deployed.json")
                        logging.info("Static publication deployed" if changed else "Static publication unchanged")
                    else:
                        logging.info("Exported %d event listings", total)
                    retry = {}
                    retry_path.unlink(missing_ok=True)
                except (httpx.HTTPError, ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as exc:
                    failures = retry.get("failures", 0) + 1
                    delay = retry_delay(failures, args.interval_s, exc)
                    retry = {"failures": failures, "retry_at": time.time() + delay}
                    write_json(retry_path, retry)
                    if not args.watch:
                        raise
                    logging.warning(
                        "Publication failed (%d consecutive), retrying after %.0fs. %s", failures, delay, exc
                    )
                    continue
                if not args.watch:
                    return
                time.sleep(args.interval_s)


def main():
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("season", type=int)
    parser.add_argument("--region", action="append", help="Repeat for multiple regions; defaults to USPA")
    parser.add_argument("--models", type=Path, required=True, help="Season model coefficients and normalization JSON")
    parser.add_argument("--archive", type=Path, help="Read a season directory of raw FIRST events instead of the API")
    parser.add_argument("--label", required=True, help="Data quality, model and historical replay assumptions")
    parser.add_argument(
        "--deploy", action="store_true", help="Publish changed data to the separate canali-data static deployment"
    )
    parser.add_argument("--watch", action="store_true", help="Keep exporting and retry failed publication cycles")
    parser.add_argument("--interval-s", type=int, default=60, help="Seconds between completed publication cycles")
    args = parser.parse_args()
    args.region = list(dict.fromkeys(args.region or ["USPA"]))
    if not 2015 <= args.season <= 2100 or any(not r.isascii() or not r.isalnum() for r in args.region):
        parser.error("invalid season or region")
    if args.interval_s < 1:
        parser.error("--interval-s must be positive")
    with suppress(KeyboardInterrupt):
        run_publisher(args)


if __name__ == "__main__":
    main()
