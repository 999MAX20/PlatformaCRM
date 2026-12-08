from collections import Counter, defaultdict

from rest_framework.exceptions import ValidationError

from apps.core.domain_errors import InvalidTransition
from .form_057_models import Form057OrthodonticEnrollment
from .form_057_visits import child_at_visit
from .identity_crypto import MedicalDataUnavailable


CONTENT_KEY = "form_057_orthodontics"
INSTALLATION_KEY = "orthodontic_installation"
RESIDENCES = ("city", "village", "unknown")
ORTHODONTIC_COLUMNS = (
    ("visits", "2. Все визиты"),
    ("city", "3. Город, всего"),
    ("city_children", "4. Город, дети"),
    ("village", "5. Село, всего"),
    ("village_children", "6. Село, дети"),
    ("enrolled", "7. Взято под наблюдение"),
    ("enrolled_children", "8. Взято детей"),
)
QUALITY_KEYS = ("unknown_residence", "unknown_age", "unknown_enrollment_age")
COUNT_KEYS = tuple(key for key, _ in ORTHODONTIC_COLUMNS) + QUALITY_KEYS
INSTALLATION_GRAPHS = {
    "fixed_mechanical": (9, "Несъёмные внутриротовые аппараты механического действия"),
    "fixed_functional": (10, "Несъёмные внутриротовые аппараты функционального действия"),
    "removable_mechanical": (11, "Съёмные внутриротовые аппараты механического действия"),
    "removable_functional": (12, "Съёмные внутриротовые аппараты функционального действия"),
    "combined": (13, "Аппараты сочетанного действия"),
    "fixed_prosthesis": (14, "Несъёмные протезы"),
    "removable_prosthesis": (15, "Съёмные протезы"),
}
PROSTHESIS_TYPES = ("fixed_prosthesis", "removable_prosthesis")
ORTHOPEDIC_GRAPH = 16
COMPLETED_TOTAL_GRAPH = 17
COMPLETION_GRAPHS = {
    "individual_teeth": (18, "Аномалии отдельных зубов"),
    "dental_arches": (19, "Аномалии зубных рядов"),
    "sagittal_bite": (20, "Сагиттальные аномалии прикуса"),
    "transverse_bite": (21, "Трансверзальные аномалии прикуса"),
    "vertical_bite": (22, "Вертикальные аномалии прикуса"),
}


def validate_installation(item, *, orthodontic_visit):
    value = item[INSTALLATION_KEY]
    invalid = ValidationError({"content": "Select an orthodontic installation type and a positive whole quantity."})
    if not isinstance(value, dict) or not isinstance(value.get("kind"), str) or value["kind"] not in INSTALLATION_GRAPHS:
        raise invalid
    if not orthodontic_visit or item.keys() & {"filling_indication", "surgery"}:
        raise ValidationError({"content": "Record a single installation classification on an orthodontic visit."})

    fields = {"kind", "quantity"}
    if value["kind"] in PROSTHESIS_TYPES:
        fields.add("orthopedic")
        if value.get("orthopedic") not in ("yes", "no", "unknown"):
            raise ValidationError({"content": "Confirm the orthopedic subtype of the prosthesis or mark it unknown."})
    quantity = value.get("quantity")
    if value.keys() != fields or type(quantity) is not int or not 1 <= quantity <= 2**31 - 1:
        raise invalid


def validate_orthodontics(value):
    if (not isinstance(value, dict) or value.keys() - {"residence", "enroll", "completion"}
            or value.get("residence") not in RESIDENCES
            or ("enroll" in value and value["enroll"] is not True)):
        raise ValidationError({"content": "Provide the confirmed residence or mark it unknown for the orthodontic visit."})
    result = dict(value)
    if "completion" in value:
        result["completion"] = _validate_treatment_completion(value["completion"])
    return result


def _validate_treatment_completion(value):
    invalid = ValidationError({"content": "Confirm completed orthodontic treatment with its outcome and anomaly categories."})
    if not isinstance(value, dict) or value.keys() != {"anomalies", "outcome"}:
        raise invalid
    categories, outcome = value["anomalies"], value["outcome"]
    if (not isinstance(categories, list) or not 1 <= len(categories) <= len(COMPLETION_GRAPHS)
            or any(not isinstance(category, str) or category not in COMPLETION_GRAPHS for category in categories)
            or len(set(categories)) != len(categories)
            or not isinstance(outcome, str) or not outcome.strip() or len(outcome) > 500):
        raise invalid
    return {"anomalies": [key for key in COMPLETION_GRAPHS if key in categories], "outcome": outcome.strip()}


def register_orthodontic_enrollment(*, version, content):
    if not content.get(CONTENT_KEY, {}).get("enroll"):
        return
    # A patient belongs to exactly one clinic. The encounter completion caller
    # holds the clinic lock and commits the registration with the visit.
    _, created = Form057OrthodonticEnrollment.objects.get_or_create(
        patient_id=version.encounter.patient_id, defaults={"version": version})
    if not created:
        raise InvalidTransition("The orthodontic enrollment cannot be recorded for this visit.",
                                errors={CONTENT_KEY: "enrollment_unavailable"})


class OrthodonticStatistics:
    def __init__(self, business_tz, birth_dates):
        self.business_tz = business_tz
        self.birth_dates = birth_dates
        self.days = defaultdict(Counter)
        self.work = defaultdict(Counter)
        self.completion_days = defaultdict(Counter)
        self.completed_patients = defaultdict(set)
        self.versions = []

    def collect(self, versions):
        for version, content in versions:
            orthodontic = content.get(CONTENT_KEY)
            if orthodontic:
                day = version.encounter.started_at.astimezone(self.business_tz).date()
                self._count(version, orthodontic, day)
                for item in content.get("procedure_items", ()):
                    if INSTALLATION_KEY in item:
                        self._count_installation(self.work[day], item[INSTALLATION_KEY])
                if completion := orthodontic.get("completion"):
                    self._count_completion(day, version.encounter.patient_id, completion["anomalies"])
            yield version, content

    def _count(self, version, orthodontic, day):
        encounter = version.encounter
        child = child_at_visit(self.birth_dates.get(encounter.patient_id), day, age_limit=15)
        counts = self.days[day]
        self.versions.append(version.pk)
        counts["visits"] += 1
        counts["unknown_age"] += child is None
        residence = orthodontic["residence"]
        if residence == "unknown":
            counts["unknown_residence"] += 1
        else:
            counts[residence] += 1
            counts[f"{residence}_children"] += child is True
        if orthodontic.get("enroll"):
            if not Form057OrthodonticEnrollment.objects.filter(version=version, patient_id=encounter.patient_id).exists():
                raise MedicalDataUnavailable()
            counts["enrolled"] += 1
            counts["enrolled_children"] += child is True
            counts["unknown_enrollment_age"] += child is None

    @staticmethod
    def _count_installation(counts, installation):
        graph, _ = INSTALLATION_GRAPHS[installation["kind"]]
        quantity = installation["quantity"]
        counts[graph] += quantity
        if installation.get("orthopedic") == "yes":
            counts[ORTHOPEDIC_GRAPH] += quantity
        elif installation.get("orthopedic") == "unknown":
            counts["unknown_orthopedic"] += quantity

    def _count_completion(self, day, patient_id, anomalies):
        # Report versions arrive in encounter order. Each graph credits the
        # first confirmed day in scope for this patient and graph.
        for graph in (COMPLETED_TOTAL_GRAPH, *(COMPLETION_GRAPHS[key][0] for key in anomalies)):
            patients = self.completed_patients[graph]
            if patient_id not in patients:
                patients.add(patient_id)
                self.completion_days[day][graph] += 1

    def report(self):
        if not self.days:
            return None
        totals = Counter()
        for counts in self.days.values():
            totals.update(counts)

        def cells(counts):
            return {key: counts[key] for key in COUNT_KEYS}

        result = {"days": [{"date": day, **cells(counts)} for day, counts in sorted(self.days.items())],
                  "totals": cells(totals), "cost_total": None}
        if self.work:
            result["work"] = self._work_report()
        if self.completion_days:
            result["completion"] = self._completion_report()
        return result

    def _work_report(self):
        totals = Counter()
        for counts in self.work.values():
            totals.update(counts)

        def cells(counts):
            return {"counts": [{"graph": graph, "total": counts[graph]} for graph in range(9, 17)],
                    "unknown_orthopedic": counts["unknown_orthopedic"]}

        return {"days": [{"date": day, **cells(counts)} for day, counts in sorted(self.work.items())],
                "totals": cells(totals)}

    def _completion_report(self):
        graphs = range(COMPLETED_TOTAL_GRAPH, 23)
        return {
            "days": [{"date": day, "counts": [{"graph": graph, "total": counts[graph]} for graph in graphs]}
                     for day, counts in sorted(self.completion_days.items())],
            "totals": [{"graph": graph, "total": len(self.completed_patients.get(graph, ()))} for graph in graphs],
        }
