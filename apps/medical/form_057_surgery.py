from collections import Counter, defaultdict

from rest_framework.exceptions import ValidationError


SURGERY_FIELDS = {
    "extraction": {"reason"},
    "operation": {"urgency"},
    "implantation": {"implant_count"},
}
METRICS = (
    "removed", "permanent", "primary", "periodontal", "unknown_reason",
    "emergency", "planned", "implants",
)


def validate_surgery(item, removed_teeth):
    surgery = item["surgery"]
    if not isinstance(surgery, dict) or not isinstance(surgery.get("kind"), str):
        raise ValidationError({"content": "Select a supported surgical intervention."})
    kind = surgery["kind"]
    if kind not in SURGERY_FIELDS or surgery.keys() != {"kind", *SURGERY_FIELDS[kind]} or "filling_indication" in item:
        raise ValidationError({"content": "Use one confirmed classification for the performed treatment position."})
    if kind == "extraction":
        teeth = item["teeth"]
        if not teeth or removed_teeth.intersection(teeth) or surgery["reason"] not in ("periodontal", "other", "unknown"):
            raise ValidationError({"content": "Select each removed FDI tooth once per visit and specify the extraction reason."})
        removed_teeth.update(teeth)
    elif kind == "operation":
        if surgery["urgency"] not in ("emergency", "planned"):
            raise ValidationError({"content": "Specify whether the operation was emergency or planned."})
    else:
        count = surgery["implant_count"]
        if type(count) is not int or not 1 <= count <= 2**31 - 1:
            raise ValidationError({"content": "Provide a positive whole number of installed implants."})


class SurgeryStatistics:
    def __init__(self, business_tz):
        self.business_tz = business_tz
        self.days = defaultdict(Counter)
        self.versions = []

    def collect(self, versions):
        for version, content in versions:
            interventions = [(item, item["surgery"]) for item in content.get("procedure_items", ()) if "surgery" in item]
            if interventions:
                self.versions.append(version.pk)
                day = version.encounter.started_at.astimezone(self.business_tz).date()
                counts = self.days[day]
                for item, surgery in interventions:
                    if surgery["kind"] == "extraction":
                        teeth = item["teeth"]
                        permanent = sum(tooth < 50 for tooth in teeth)
                        counts["removed"] += len(teeth)
                        counts["permanent"] += permanent
                        counts["primary"] += len(teeth) - permanent
                        if surgery["reason"] == "periodontal":
                            counts["periodontal"] += len(teeth)
                        if surgery["reason"] == "unknown":
                            counts["unknown_reason"] += len(teeth)
                    elif surgery["kind"] == "operation":
                        counts[surgery["urgency"]] += 1
                    else:
                        counts["implants"] += surgery["implant_count"]
            yield version, content

    def report(self):
        if not self.days:
            return None
        totals = Counter()
        for counts in self.days.values():
            totals.update(counts)
        return {
            "days": [{"date": day, **{key: counts[key] for key in METRICS}} for day, counts in sorted(self.days.items())],
            "totals": {key: totals[key] for key in METRICS},
        }
