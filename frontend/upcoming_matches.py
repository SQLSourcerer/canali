"""Estimate win chances and scoring contributions for scheduled qualifications."""

import numpy as np


def upcoming_matches(snapshot, *, draws: int = 20_000) -> list[dict]:
    if snapshot.schedule is None:
        return []
    schedule = snapshot.schedule
    # Previously published engine archives have no match-number field.
    numbers = getattr(schedule, "numbers", None) or range(1, len(schedule.stations) + 1)
    played = snapshot.progress.played if snapshot.progress else [False] * len(schedule.stations)
    team_points = {team: sum(components.values()) for team, components in snapshot.field.predicted.items()}
    model = snapshot.models.score
    rng = np.random.default_rng(snapshot.seed)
    forecasts = []
    for number, stations, is_played in zip(numbers, schedule.stations, played, strict=True):
        if is_played:
            continue
        contributions = [[{"team": team, "points": team_points[team]} for team in side] for side in stations]
        totals = [sum(team["points"] for team in alliance) for alliance in contributions]
        predictions = np.broadcast_to(totals, (draws, 2))
        scores = model.sample(predictions, rng) + model.foul_points(predictions.shape, rng)
        red, blue = scores.T
        forecasts.append({
            "number": number,
            "red": {"teams": contributions[0], "win": float(np.mean(red > blue))},
            "blue": {"teams": contributions[1], "win": float(np.mean(blue > red))},
            "tie": float(np.mean(red == blue)),
        })
    return forecasts
