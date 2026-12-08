from collections import Counter, defaultdict

from .form_057_prevention import report_source


PREVENTION_COUNTS = ("examined", "needed", "completed", "unknown_exam", "unknown_need", "unlinked_outcomes")


class PreventionStatistics:
    def __init__(self, actor, business_tz):
        self.actor = actor
        self.business_tz = business_tz
        self.days = defaultdict(Counter)
        self.sources = []
        self.seen = defaultdict(set)

    def _count_patient(self, row, metric, patient_id):
        if patient_id not in self.seen[metric]:
            self.seen[metric].add(patient_id)
            row[metric] += 1

    def collect(self, versions):
        for version, content in versions:
            visit = version.encounter
            day = visit.started_at.astimezone(self.business_tz).date()
            row = self.days[day]
            data = content.get("form_057_prevention", {})
            exam = data.get("exam")
            if exam is None:
                row["unknown_exam"] += 1
            if exam == "planned":
                self._count_patient(row, "examined", visit.patient_id)
                if data.get("need") == "required":
                    self._count_patient(row, "needed", visit.patient_id)
                elif "need" not in data:
                    row["unknown_need"] += 1
            if data.get("completed_here"):
                self._count_patient(row, "completed", visit.patient_id)
            if "completed_for" in data:
                source = report_source(actor=self.actor, encounter=visit, source_id=data["completed_for"])
                if source is None:
                    row["unlinked_outcomes"] += 1
                else:
                    self.sources.append(source.pk)
                    self._count_patient(row, "completed", visit.patient_id)
            if data:
                self.sources.append(version.pk)
            yield version, content

    def report(self):
        total = Counter()
        for counts in self.days.values():
            total.update(counts)
        return {
            "days": [{"date": day, **{key: counts[key] for key in PREVENTION_COUNTS}}
                     for day, counts in sorted(self.days.items())],
            "totals": {key: total[key] for key in PREVENTION_COUNTS},
        }
