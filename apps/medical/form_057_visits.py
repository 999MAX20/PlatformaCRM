from collections import Counter, defaultdict


VISIT_KEYS = ("benefit", "primary", "primary_child", "repeat")


def child_at_visit(birth_date, day, *, age_limit=14):
    if birth_date is None or birth_date > day:
        return None
    return (day.year, day.month, day.day) < (birth_date.year + age_limit, birth_date.month, birth_date.day)


class VisitStatistics:
    def __init__(self, business_tz, birth_dates):
        self.business_tz = business_tz
        self.birth_dates = birth_dates
        self.days = defaultdict(Counter)
        self.confirmed_versions = []

    def collect(self, versions):
        for version, content in versions:
            encounter = version.encounter
            day = encounter.started_at.astimezone(self.business_tz).date()
            child = child_at_visit(self.birth_dates.get(encounter.patient_id), day)
            visit = content.get("form_057_visit", {})
            kind, benefit = visit.get("kind"), visit.get("benefit")
            counts = self.days[day]
            counts["benefit"] += benefit == "other_group"
            counts["unknown_benefit"] += benefit is None
            counts["primary"] += kind == "primary"
            counts["repeat"] += kind == "repeat"
            counts["unknown_kind"] += kind is None
            counts["primary_child"] += kind == "primary" and child is True
            counts["unknown_primary_child"] += (
                (kind is None and child is not False) or (kind == "primary" and child is None)
            )
            if visit:
                self.confirmed_versions.append(version.pk)
            yield version, content

    def report(self, fillings):
        filling_days = {day["date"]: sum(row["total"] for row in day["counts"])
                        for day in fillings["days"]} if fillings else {}

        def cells(counts, filling_total):
            return {
                **{key: counts[key] for key in VISIT_KEYS},
                "unknown_benefit": counts["unknown_benefit"],
                "unknown_kind": counts["unknown_kind"],
                "unknown_primary_child": counts["unknown_primary_child"],
                "graph_7": filling_total,
            }

        total = Counter()
        for counts in self.days.values():
            total.update(counts)
        return {"days": [{"date": day, **cells(counts, filling_days.get(day, 0))}
                         for day, counts in sorted(self.days.items())],
                "totals": cells(total, sum(filling_days.values()))}
