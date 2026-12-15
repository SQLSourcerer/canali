"""Prepare static forecast inputs for the event browser."""

import argparse
import hashlib
import io
import json
import runpy
import sys
import tempfile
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
        for package in ("sim", "warehouse", "epa", "pridge"):
            for name in ("__init__.py", *prepared["MODULES"][package]):
                source = REPO / package / "src" / package / name
                data = source.read_bytes()
                member = TarInfo(f"{package}/{name}")
                member.size = len(data)
                bundle.addfile(member, io.BytesIO(data))
        for name in (
            "snapshot.py",
            "forecast.py",
            "assemble.py",
            "season.py",
            "playoff_input.py",
            "components.py",
            "compute.py",
            "first_event.py",
            "engine_version.py",
            "forecast_store.py",
        ):
            data = (REPO / "worker" / "src" / name).read_bytes()
            member = TarInfo(name)
            member.size = len(data)
            bundle.addfile(member, io.BytesIO(data))
        for name in ("partner_comparison.py", "auto_leave.py", "browser_season.py"):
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


def asset(output, kind, document):
    data = json.dumps(document, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()
    filename = f"{kind}-{hashlib.sha256(data).hexdigest()}.json"
    path = output / filename
    if not path.exists():
        path.write_bytes(data)
    return f"/generated/{filename}"


def main():
    from publish import export_catalog

    parser = argparse.ArgumentParser(description="Build an offline demonstration from synthetic FIRST records")
    parser.add_argument("--name", default="Sample qualifier")
    parser.add_argument("--label", default="Synthetic demonstration · sample teams and model coefficients")
    args = parser.parse_args()
    event = {
        "code": "DEMO",
        "eventId": "00000000-0000-4000-8000-000000000001",
        "regionCode": "USPA",
        "type": 2,
        "typeName": "Qualifier",
        "name": args.name,
        "dateStart": "2025-12-01",
    }
    source = {
        "event": event,
        "teams": {"teams": [{"teamNumber": t, "nameShort": f"Team {t}"} for t in range(1, 13)]},
        "schedule": {"schedule": []},
        "scores": {"matchScores": []},
    }
    export_catalog(
        [event],
        2025,
        region="USPA",
        label=args.label,
        first=None,
        models=ROOT / "demo-models.json",
        engine=build_engine(),
        sources={"DEMO": source},
    )
    sys.stdout.write(f"Published synthetic event records for {args.name}\n")


if __name__ == "__main__":
    main()
