import sys
from pathlib import Path

import pytest
from snapshot import EventSnapshot

sys.path.insert(0, str(Path(__file__).parents[1]))
from pick_availability import pick_availability
from upcoming_matches import upcoming_matches


@pytest.fixture
def snapshot():
    source = Path(__file__).parents[2] / "worker/fixtures/forecast.json"
    return EventSnapshot.model_validate_json(source.read_text())


def test_upcoming_matches_use_official_numbers_and_support_older_snapshots(snapshot):
    legacy_matches = upcoming_matches(snapshot, draws=100)
    assert [match["number"] for match in legacy_matches] == [3, 4, 5, 6]

    document = snapshot.model_dump()
    document["schedule"]["numbers"] = [1, 2, 4, 5, 7, 8]
    numbered_snapshot = EventSnapshot.model_validate(document)
    matches = upcoming_matches(numbered_snapshot, draws=100)
    assert [match["number"] for match in matches] == [4, 5, 7, 8]
    for match, legacy in zip(matches, legacy_matches, strict=True):
        assert match == {**legacy, "number": match["number"]}
        assert match["red"]["win"] + match["blue"]["win"] + match["tie"] == pytest.approx(1)


def test_pick_availability_reserves_captain_and_accounts_for_earlier_alliances(snapshot):
    captain = 1
    result = pick_availability(snapshot, captain, trials=16)
    assert result["trials"] == 16
    assert result["teams"].keys() == snapshot.field.predicted.keys() - {captain}
    for previous_picks, rows in enumerate(zip(*result["teams"].values(), strict=True)):
        assert sum(row["picked"] for row in rows) == pytest.approx(previous_picks)
        assert sum(row["captain"] for row in rows) == pytest.approx(previous_picks)
        for row in rows:
            assert row["available"] == pytest.approx(1 - row["picked"] - row["captain"])
