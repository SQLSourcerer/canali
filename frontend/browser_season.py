"""Build the simulator's in-memory inputs from public FIRST records in Pyodide."""

import hashlib
import json
from collections import Counter, defaultdict

import numpy as np
from assemble import AssemblyInput, assemble
from playoff_input import current_playoff
from season import Config, init_scale, prepare, priors, replay

from epa.constants import MEASURED_INIT_SCALES
from epa.scale import Scale
from pridge.estimator import fit
from sim.award_model import AWARD_NAMES, INSPIRE_PLACED
from sim.selection import alliance_count, alliance_size
from warehouse.tier import EventTier, tier_for


def qualification_ridge(event, prior, penalty, season):
    columns = {row["number"]: i for i, row in enumerate(prior)}
    beta = np.array([row["epa"] for row in prior])
    sides = [side for match in event.stream(season) for side in (match.red, match.blue)]
    if sides:
        design = np.zeros((len(sides), len(columns)))
        for index, side in enumerate(sides):
            for team in side.teams:
                design[index, columns[team]] = 1
        beta = fit(design, np.array([side.score_no_foul for side in sides]), beta, penalty).beta
    return {team: float(beta[i]) for team, i in columns.items()}


def verified_order(event, source):
    if not event.matches or any(m.red_score is None for m in event.matches):
        return None
    played = Counter(
        slot["teamNumber"]
        for row in source["schedule"]["schedule"]
        for slot in row["teams"]
        if not slot.get("surrogate")
    )
    rows = sorted(source.get("rankings", []), key=lambda r: r["rank"])
    if len(rows) != len(event.roster) or {r["teamNumber"] for r in rows} != set(event.roster):
        return None
    if all(r["rank"] == i and r["matchesPlayed"] == played[r["teamNumber"]] for i, r in enumerate(rows, 1)):
        return [str(r["teamNumber"]) for r in rows]
    return None


class BrowserSeason:
    def __init__(self, settings):
        self.config = Config.model_validate(
            {key: settings[key] for key in ("rule_pack", "previous_norm", "second_norm") if key in settings}
        )
        self.pack = self.config.rule_pack
        self.season = self.pack.season
        self.scale = (
            Scale(**settings["scale"])
            if settings.get("scale")
            else (MEASURED_INIT_SCALES.get(self.season) or init_scale(self.season, []))
        )
        if self.scale.season != self.season:
            raise ValueError("Rating scale and rule pack seasons differ")
        self.models = settings["models"]
        self.penalty = settings["ridge_lambda"]
        if not self.penalty > 0:
            raise ValueError("A positive ridge penalty is required")
        self.history = {}
        self.allied = defaultdict(set)
        self.awards = defaultdict(Counter)
        self.advanced = defaultdict(set)
        self.last = ""

    def inputs(self, source):
        metadata = source["event"]
        event = prepare({k: source[k] for k in ("event", "teams", "schedule", "scores")}, metadata["code"], self.pack)
        if event.key <= self.last:
            raise ValueError("Season events must be replayed in chronological order")
        history = {t: self.history[t] for t in event.roster if t in self.history}
        seats = source.get("alliances", [])
        size = alliance_size(event.event_type)
        selected = (
            bool(event.matches)
            and all(m.red_score is not None for m in event.matches)
            and len(seats) == alliance_count(self.pack.structure, len(event.roster))
            and all(a["captain"] and len(a["picks"]) >= size - 1 for a in seats)
        )
        bracket = source.get("playoff_schedule", {"schedule": []})
        if not selected and any(row["scoreRedFinal"] is not None for row in bracket["schedule"]):
            raise ValueError("Waiting for complete alliance selections for playoff scores")
        alliance_rows = [
            {
                "number": a["number"],
                "captain": {"teamNumber": a["captain"]},
                **{f"round{i}": {"teamNumber": t} for i, t in enumerate(a["picks"], 1)},
            }
            for a in seats
        ]
        advancement = source.get("advancement") or {}
        target = advancement.get("advancesTo")
        slots = None
        if advancement.get("slots"):
            slots = {
                "count": advancement["slots"],
                "already_advanced": self.advanced[target].intersection(event.roster) if target else set(),
                "first_championship": advancement.get("fcmpReserved")
                if tier_for(event.event_type) == EventTier.RCMP
                else None,
            }
        options = AssemblyInput(
            models=self.models,
            selection_published=selected,
            alliances={"alliances": alliance_rows},
            playoff_schedule=bracket,
            playoff_scores=source.get("playoff_scores", {"matchScores": []}),
            context={
                "allied": {t: self.allied[t] for t in event.roster},
                "history": {t: dict(self.awards[t]) for t in event.roster},
                "inspire_won_before": [t for t in event.roster if self.awards[t]["Inspire"]],
                "slots": slots,
            },
        )
        return event, history, options

    def delta(self, source):
        event, history, options = self.inputs(source)
        alliances, games, breakdowns, _ = current_playoff(event, self.pack, options)
        ratings = replay(
            event, self.season, history, self.config, self.scale, playoffs=games, playoff_breakdowns=breakdowns
        )
        advancement = source.get("advancement") or {}
        return {
            "key": event.key,
            "ratings": ratings,
            "alliances": alliances or [],
            "awards": source.get("awards", []),
            "target": advancement.get("advancesTo"),
            "advanced": [
                r.get("team", r.get("teamNumber"))
                for r in advancement.get("advancement") or []
                if not r.get("declined")
            ],
        }

    def apply(self, delta):
        if delta["key"] <= self.last:
            raise ValueError("Invalid cached event order")
        self.last = delta["key"]
        for row in delta["ratings"]:
            self.history[row["team"]] = row
        for alliance in delta["alliances"]:
            for team in alliance:
                self.allied[team].update(set(alliance) - {team})
        for row in delta["awards"]:
            name = AWARD_NAMES.get(row.get("awardId"))
            team = row.get("teamNumber")
            if name and team:
                if name == "Inspire":
                    self.awards[team][INSPIRE_PLACED] += 1
                if (row.get("series") or 1) == 1:
                    self.awards[team][name] += 1
        if delta["target"]:
            self.advanced[delta["target"]].update(delta["advanced"])

    def forecast(self, source):
        event, history, options = self.inputs(source)
        snapshot = assemble(event, source, self.config, self.scale, history=history, options=options)
        prior = priors(event, self.season, history, self.config, self.scale)
        document = snapshot.model_dump(mode="json")
        canonical = json.dumps(document, sort_keys=True, allow_nan=False).encode()
        return {
            "snapshot": document,
            "source_snapshot_sha256": hashlib.sha256(canonical).hexdigest(),
            "teams": {
                str(t["teamNumber"]): t.get("nameShort") or f"Team {t['teamNumber']}" for t in source["teams"]["teams"]
            },
            "official_order": verified_order(event, source),
            "pridge": qualification_ridge(event, prior, self.penalty, self.season),
        }
