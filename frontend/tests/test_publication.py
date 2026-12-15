import hashlib
import io
import json
import sys
import tarfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
from prepare import build_engine, catalog_path, write_catalog
from publish import export_catalog, polling_windows

ROOT = Path(__file__).parents[2]


def test_poll_windows_respect_local_days_and_daylight_saving():
    from datetime import UTC, datetime

    event = {"dateStart": "2026-03-07", "dateEnd": "2026-03-08", "timezone": "America/New_York"}
    windows = polling_windows(event, [{"startTime": "2026-03-07T10:30:00"}])
    assert [[datetime.fromtimestamp(t / 1000, UTC).isoformat() for t in window] for window in windows] == [
        ["2026-03-07T15:00:00+00:00", "2026-03-08T00:30:00+00:00"],
        ["2026-03-08T12:00:00+00:00", "2026-03-08T23:30:00+00:00"],
    ]


def test_publication_uses_raw_records_and_keeps_content_addressed_assets(tmp_path):
    engine = build_engine(tmp_path)
    assert build_engine(tmp_path) == engine
    decoded = (tmp_path / Path(engine["engine_url"]).name).read_bytes()
    assert hashlib.sha256(decoded).hexdigest() == engine["engine_sha256"]
    with tarfile.open(fileobj=io.BytesIO(decoded)) as archive:
        for member in archive.getmembers():
            assert member.isfile() and not member.name.startswith("/") and ".." not in Path(member.name).parts
            source = (
                ROOT
                / (
                    "frontend"
                    if member.name in ("partner_comparison.py", "auto_leave.py", "browser_season.py")
                    else "worker/src"
                )
                / member.name
            )
            assert archive.extractfile(member).read() == source.read_bytes()
    event = {
        "code": "A",
        "regionCode": "USPA",
        "type": "2",
        "typeName": "Qualifier",
        "name": "Test",
        "dateStart": "2025-11-11",
        "eventId": "00000000-0000-4000-8000-000000000001",
    }
    rows = [{"teamNumber": t, "private": "excluded"} for t in range(1, 13)]
    source = {
        "event": event,
        "teams": {"teams": rows},
        "schedule": {"schedule": []},
        "scores": {"matchScores": []},
    }

    def publish(events):
        return export_catalog(
            events,
            2025,
            region="USPA",
            label="Test",
            first=None,
            sources={"A": source},
            models=ROOT / "frontend/demo-models.json",
            engine=engine,
            output=tmp_path,
        )

    events = [event, {**event, "code": "B"}, {**event, "code": "BR", "regionCode": "BR"}]
    catalog = publish(events)
    region_path = catalog_path(tmp_path, 2025, "USPA")
    assert len(catalog["events"]) == 2
    assert catalog["events"][1]["forecast_url"] is None
    path = tmp_path / Path(catalog["events"][0]["forecast_url"]).name
    doc = json.loads(path.read_text())
    assert "private" not in doc["teams"]["teams"][0]
    assert set(doc) == {"teams", "event", "schedule", "scores"}
    settings = json.loads((tmp_path / Path(catalog["replay"]["settings_url"]).name).read_text())
    assert set(settings) == {"rule_pack", "models", "ridge_lambda"}
    before_time = region_path.stat().st_mtime_ns
    assert publish(events) == catalog
    assert region_path.stat().st_mtime_ns == before_time
    rows[0]["city"] = "Town"
    updated = publish(events)
    assert updated["events"][0]["forecast_url"] != catalog["events"][0]["forecast_url"]
    assert path.exists()
    before = region_path.read_bytes()
    rows.append(rows[0])
    with pytest.raises(ValueError, match="unique"):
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
