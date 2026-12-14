"""Estimate first-pick availability assuming a particular team is captaining."""

import numpy as np

from sim.event import _alliance_predictions, _match_mates
from sim.match import draw_matches
from sim.pick_model import PickField
from sim.selection import alliance_count, select_alliances
from sim.standings import RankingRules, standings


def pick_availability(snapshot, captain: int, *, trials: int = 1_000) -> dict:
    field = snapshot.field
    if captain not in field.predicted:
        raise ValueError("Choose a captain from this event.")
    if trials < 1:
        raise ValueError("Pick availability needs at least one simulation.")

    count = alliance_count(snapshot.rule_pack.structure, len(field.predicted))
    draw = snapshot.draw()
    rng = np.random.default_rng(snapshot.seed)
    progress = snapshot.progress.build() if snapshot.progress else None
    season = snapshot.models.build().season
    rules = RankingRules.from_pack(snapshot.rule_pack)
    ratings = {team: field.rating(team) for team in field.predicted}
    candidates = tuple(sorted(ratings.keys() - {captain}))
    indices = {team: index for index, team in enumerate(candidates)}
    first_picked = np.zeros((count - 1, len(candidates)), dtype=int)
    earlier_captain = np.zeros_like(first_picked)
    cached_schedule = None

    for _ in range(trials):
        _, schedule = draw(rng)
        if schedule is not cached_schedule:
            predictions = _alliance_predictions(field, schedule)
            mates = _match_mates(schedule)
            cached_schedule = schedule
        if progress is not None and np.all(progress.played):
            results = progress.results
        else:
            results = draw_matches(season, snapshot.rule_pack, predictions, field.event_type, rng)
            if progress is not None:
                results = progress.merged(results)
        # Reserve the chosen captain so other alliances cannot pick them.
        ranked = standings(schedule, results, rules, rng)
        eligible = tuple(int(team) for team in ranked.teams if team != captain)
        picks = select_alliances(
            PickField(eligible, np.array([ratings[t] for t in eligible]), mates, field.allied, field.city, field.team_age),
            snapshot.models.pick,
            count - 1,
            2,
            rng,
        )
        for index, (lead, partner) in enumerate(picks):
            earlier_captain[index, indices[lead]] += 1
            first_picked[index, indices[partner]] += 1

    def cumulative(counts):
        return np.vstack((np.zeros(len(candidates)), counts.cumsum(axis=0))) / trials

    picked, leads = cumulative(first_picked), cumulative(earlier_captain)
    return {
        "trials": trials,
        "teams": {
            team: [
                {"picked": float(p), "captain": float(c), "available": float(1 - (p + c))}
                for p, c in zip(picked[:, index], leads[:, index], strict=True)
            ]
            for team, index in indices.items()
        },
    }
