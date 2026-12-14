import hashlib
import io
import json
import sys
import tarfile
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
from prepare import build_engine, catalog_path, publish_event, write_catalog
from publish import export_catalog, official_order
from snapshot import EventSnapshot

ROOT = Path(__file__).parents[2]


def test_publication_requires_only_snapshots_and_keeps_content_addressed_assets(tmp_path):
    engine = build_engine(tmp_path)
    assert build_engine(tmp_path) == engine
    decoded = (tmp_path / Path(engine["engine_url"]).name).read_bytes()
    assert hashlib.sha256(decoded).hexdigest() == engine["engine_sha256"]
    with tarfile.open(fileobj=io.BytesIO(decoded)) as archive:
        for member in archive.getmembers():
            assert member.isfile() and not member.name.startswith("/") and ".." not in Path(member.name).parts
            source = (
                ROOT
                / ("frontend" if member.name in ("partner_comparison.py", "auto_leave.py") else "worker/src")
                / member.name
            )
            assert archive.extractfile(member).read() == source.read_bytes()
    snap = EventSnapshot.model_validate_json((ROOT / "worker/fixtures/forecast.json").read_text())
    event = {
        "code": "A",
        "regionCode": "USPA",
        "name": "Test qualifier",
        "type": "2",
        "dateStart": "2026-01-10T00:00:00",
        "dateEnd": "2026-01-10T00:00:00",
    }
    teams = [{"teamNumber": t, "nameShort": f"Name {t}"} for t in snap.field.predicted]
    first = SimpleNamespace(event_teams=lambda *_: SimpleNamespace(status=200, data={"teams": teams}))
    snapshots = tmp_path / "snapshots"
    source = snapshots / "2025-A" / "snapshot.json"
    source.parent.mkdir(parents=True)
    source.write_text(snap.model_dump_json())

    def publish(events):
        return export_catalog(
            events,
            2025,
            region="USPA",
            label="Historical demo",
            first=first,
            snapshots=snapshots,
            engine=engine,
            output=tmp_path,
        )

    events = [event, {**event, "code": "B"}, {**event, "code": "BR", "regionCode": "BR"}]
    catalog = publish(events)
    region_path = catalog_path(tmp_path, 2025, "USPA")
    index_before = (tmp_path / "index.json").read_bytes()
    assert len(catalog["events"]) == 2
    assert catalog["events"][1]["forecast_url"] is None
    doc = json.loads((tmp_path / Path(catalog["events"][0]["forecast_url"]).name).read_text())
    assert doc["teams"]["1"] == "Name 1"
    assert doc["snapshot"]["season_prior"] is None
    assert "forecast" not in doc
    before = region_path.read_bytes()
    before_time = region_path.stat().st_mtime_ns
    assert publish(events) == catalog
    assert region_path.read_bytes() == before
    assert region_path.stat().st_mtime_ns == before_time
    source.write_text(snap.model_copy(update={"seed": snap.seed + 1}).model_dump_json())
    updated = publish(events)
    assert (tmp_path / "index.json").read_bytes() == index_before
    assert updated["events"][0]["forecast_url"] != catalog["events"][0]["forecast_url"]
    assert (tmp_path / Path(catalog["events"][0]["forecast_url"]).name).exists()
    before = region_path.read_bytes()
    teams.pop()
    with pytest.raises(ValueError, match="roster differs"):
        publish([event])
    assert region_path.read_bytes() == before
    with pytest.raises(ValueError, match="no matching"):
        publish([])


def test_region_and_season_publication_preserves_other_catalogs_and_indexes_membership(tmp_path):
    pa = {"season": 2025, "region": "USPA", "region_name": "Pennsylvania", "events": [{"code": "Q1"}]}
    write_catalog(pa, tmp_path)
    before = catalog_path(tmp_path, 2025, "USPA").read_bytes()
    write_catalog({**pa, "region": "USNJ", "region_name": "New Jersey"}, tmp_path)
    write_catalog({**pa, "season": 2024}, tmp_path)
    assert catalog_path(tmp_path, 2025, "USPA").read_bytes() == before
    index = json.loads((tmp_path / "index.json").read_text())
    assert {(r["season"], r["region"]) for r in index["regions"]} == {
        (2025, "USPA"),
        (2025, "USNJ"),
        (2024, "USPA"),
    }
    write_catalog({**pa, "events": [{"code": "Q2"}]}, tmp_path)
    index = json.loads((tmp_path / "index.json").read_text())
    assert next(r for r in index["regions"] if r["season"] == 2025 and r["region"] == "USPA")["event_codes"] == ["Q2"]


def test_published_rankings_require_complete_results_and_match_the_schedule(tmp_path):
    snap = EventSnapshot.model_validate_json((ROOT / "worker/fixtures/forecast.json").read_text())
    assert official_order(None, 2025, "A", snap) is None
    snap.progress.played = [True] * len(snap.schedule.stations)
    schedule = snap.schedule.build()
    appearances = schedule.stations[~schedule.surrogate].tolist()
    teams = sorted(snap.field.predicted, reverse=True)
    rows = [
        {"teamNumber": team, "rank": rank, "matchesPlayed": appearances.count(team)}
        for rank, team in enumerate(teams, 1)
    ]
    response = SimpleNamespace(status=200, data={"rankings": rows[::-1]})
    first = SimpleNamespace(rankings=lambda *_: response)
    order = official_order(first, 2025, "A", snap)
    assert order == list(map(str, teams))
    listing = publish_event({"official_order": order}, snap, {}, output=tmp_path)
    document = json.loads((tmp_path / Path(listing["forecast_url"]).name).read_text())
    assert document["official_order"] == listing["official_order"] == order
    assert publish_event({}, snap, {}, output=tmp_path, previous=document) == listing
    changed = snap.model_copy(update={"seed": snap.seed + 1})
    assert "official_order" not in publish_event({}, changed, {}, output=tmp_path, previous=document)

    for change in ({"rank": 2}, {"teamNumber": teams[1]}, {"matchesPlayed": -1}, {"rank": 0}):
        response.data = {"rankings": [{**rows[0], **change}, *rows[1:]]}
        assert official_order(first, 2025, "A", snap) is None
    response.data = {"rankings": rows[:-1]}
    assert official_order(first, 2025, "A", snap) is None
    response.status = 404
    response.data = None
    assert official_order(first, 2025, "A", snap) is None
