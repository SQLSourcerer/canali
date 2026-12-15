"""Replay the same raw records used by the native Worker assembly tests."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
sys.path.insert(0, str(Path(__file__).parents[2] / "worker/tests"))
from browser_season import BrowserSeason
from test_assemble import source
from test_playoff_assembly import setting, snapshot

ROOT = Path(__file__).parents[2]


@pytest.fixture
def settings():
    return {**json.loads((ROOT / "worker/fixtures/forecast.json").read_text()), "ridge_lambda": 1.28}


def test_playoff_matches_native_and_adjusts_epa_only(settings):
    native = setting(settings, [(120, 80)])
    expected = snapshot(settings, native)
    settings["scale"] = vars_scale()
    raw = source()
    engine = BrowserSeason(settings)
    initial = engine.forecast(raw)
    raw.update(
        alliances=[{"number": 1, "captain": 1, "picks": [2]}, {"number": 2, "captain": 3, "picks": [4]}],
        playoff_schedule=native.playoff_schedule,
        playoff_scores=native.playoff_scores,
    )
    result = engine.forecast(raw)
    assert result["snapshot"]["field"]["predicted"] == expected.model_dump(mode="json")["field"]["predicted"]
    assert result["snapshot"]["progress"] == expected.model_dump(mode="json")["progress"]
    assert initial["pridge"] == result["pridge"]
    assert initial["source_snapshot_sha256"] != result["source_snapshot_sha256"]


def vars_scale():
    from dataclasses import asdict

    from season import init_scale

    return asdict(init_scale(2025, []))


def test_history_cache_and_replay_agree_after_correction(settings):
    raw = source()
    raw.update(
        awards=[{"awardId": 11, "teamNumber": 1, "series": 1}],
        advancement={"advancesTo": "RCMP", "advancement": [{"team": 2}]},
    )
    next_event = source("B", "2025-10-15")
    next_event["advancement"] = {"slots": 2, "advancesTo": "RCMP"}
    engine = BrowserSeason(settings)
    delta = engine.delta(raw)
    engine.apply(delta)
    expected = engine.forecast(next_event)
    assert expected["snapshot"]["field"]["inspire_won_before"] == [1]
    assert expected["snapshot"]["slots"]["already_advanced"] == [2]
    restored = BrowserSeason(settings)
    restored.apply(json.loads(json.dumps(delta)))
    assert restored.forecast(next_event) == expected
    with pytest.raises(ValueError, match="order"):
        restored.apply(delta)
    corrected = BrowserSeason(settings)
    raw["schedule"]["schedule"].pop()
    raw["scores"]["matchScores"].pop()
    corrected.apply(corrected.delta(raw))
    revised = corrected.forecast(next_event)
    assert revised["pridge"] != expected["pridge"]
    assert revised["source_snapshot_sha256"] != expected["source_snapshot_sha256"]
