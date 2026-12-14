"""Prepare static forecast inputs for the event browser."""

import argparse
import hashlib
import io
import json
import runpy
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from tarfile import TarFile, TarInfo

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
OUTPUT = ROOT / "public" / "generated"


def write_json(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(document, allow_nan=False)
    if path.exists() and path.read_text(encoding="utf-8") == data:
        return
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as temporary:
        temporary.write(data)
    try:
        Path(temporary.name).replace(path)
    finally:
        Path(temporary.name).unlink(missing_ok=True)


def catalog_path(output, season, region):
    return output / "catalogs" / str(season) / f"{region}.json"


def write_catalog(document, output=OUTPUT):
    write_json(catalog_path(output, document["season"], document["region"]), document)
    regions = []
    for path in sorted((output / "catalogs").glob("*/*.json")):
        catalog = json.loads(path.read_text(encoding="utf-8"))
        regions.append(
            {
                "season": catalog["season"],
                "region": catalog["region"],
                "region_name": catalog["region_name"],
                "catalog_url": f"/generated/catalogs/{catalog['season']}/{catalog['region']}.json",
                "event_codes": [event["code"] for event in catalog["events"]],
            }
        )
    write_json(output / "index.json", {"regions": regions})


def build_engine(output=OUTPUT):
    prepared = runpy.run_path(str(REPO / "worker" / "prepare.py"))
    sys.path.insert(0, str(REPO / "worker" / "src"))
    buffer = io.BytesIO()
    with TarFile(fileobj=buffer, mode="w") as bundle:
        for package in ("sim", "warehouse"):
            for name in ("__init__.py", *prepared["MODULES"][package]):
                source = REPO / package / "src" / package / name
                data = source.read_bytes()
                member = TarInfo(f"{package}/{name}")
                member.size = len(data)
                bundle.addfile(member, io.BytesIO(data))
        for name in ("snapshot.py", "forecast.py"):
            data = (REPO / "worker" / "src" / name).read_bytes()
            member = TarInfo(name)
            member.size = len(data)
            bundle.addfile(member, io.BytesIO(data))
        for name in ("partner_comparison.py", "auto_leave.py"):
            data = (ROOT / name).read_bytes()
            member = TarInfo(name)
            member.size = len(data)
            bundle.addfile(member, io.BytesIO(data))
    digest = hashlib.sha256(buffer.getvalue()).hexdigest()
    output.mkdir(parents=True, exist_ok=True)
    filename = f"engine-{digest}.tar"
    (output / filename).write_bytes(buffer.getvalue())
    engine = {
        "engine_url": f"/generated/{filename}",
        "engine_sha256": digest,
        "engine_version": runpy.run_path(str(REPO / "worker" / "src" / "engine_version.py"))["ENGINE_VERSION"],
    }
    return engine


def publish_event(metadata, snapshot, engine, *, output=OUTPUT, previous=None):
    source_hash = hashlib.sha256(snapshot.model_dump_json().encode()).hexdigest()
    if previous and previous.get("source_snapshot_sha256") == source_hash and previous.get("official_order"):
        # A temporary rankings outage should not remove verified standings for these exact inputs.
        metadata = {**metadata, "official_order": metadata.get("official_order", previous["official_order"])}
    frozen = snapshot.model_copy(update={"season_prior": None})
    document = {
        **metadata,
        **engine,
        "source_revision": None,
        "source_snapshot_sha256": source_hash,
        "snapshot": frozen.model_dump(mode="json"),
    }
    if previous and {k: v for k, v in previous.items() if k != "published_at"} == document:
        document["published_at"] = previous["published_at"]
    else:
        document["published_at"] = datetime.now(UTC).isoformat()
    data = json.dumps(document, allow_nan=False).encode()
    filename = f"event-{hashlib.sha256(data).hexdigest()}.json"
    (output / filename).write_bytes(data)
    return {
        **metadata,
        "forecast_url": f"/generated/{filename}",
        "status": "complete",
        "published_at": document["published_at"],
        "source_revision": document["source_revision"],
        "played": sum(frozen.progress.played) if frozen.progress else 0,
        "scheduled": len(frozen.schedule.stations) if frozen.schedule else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, help="Defaults to the synthetic fixture")
    parser.add_argument("--name", default="Sample qualifier")
    parser.add_argument("--label", default="Synthetic demonstration · sample teams and model coefficients")
    args = parser.parse_args()
    engine = build_engine()
    from snapshot import EventSnapshot

    path = args.snapshot or REPO / "worker" / "fixtures" / "forecast.json"
    snapshot = EventSnapshot.model_validate_json(path.read_text(encoding="utf-8"))
    metadata = {
        "code": "DEMO",
        "season": snapshot.rule_pack.season,
        "name": args.name,
        "label": args.label,
        "date_start": None,
        "date_end": None,
        "city": "",
        "venue": "",
        "type": "Demonstration",
        "source_url": None,
        "teams": {str(team): f"Team {team}" for team in snapshot.field.predicted},
    }
    event = publish_event(metadata, snapshot, engine)
    write_catalog(
        {
            "season": snapshot.rule_pack.season,
            "region": "USPA",
            "region_name": "Pennsylvania",
            "published_at": datetime.now(UTC).isoformat(),
            "events": [event],
        },
    )
    print(f"Published forecast inputs for {args.name}: {len(snapshot.field.predicted)} teams")


if __name__ == "__main__":
    main()
