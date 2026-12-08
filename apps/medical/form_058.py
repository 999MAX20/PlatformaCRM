from django.db import transaction

from .encounter_content import CLINICAL_FIELDS, clinical_field_status
from .models import MedicalDocumentArtifact
from .tooth_reads import read_tooth_snapshot


REQUIRED_PROFILE_FIELDS = ("full_name", "iin", "date_of_birth", "sex", "address")
OPTIONAL_PROFILE_FIELDS = ("nationality", "settlement_type", "workplace", "position",
                           "education", "insurer", "policy_number")
REQUIRED_CLINICAL_TEXT_FIELDS = frozenset(("diagnosis", "examination"))
FORM_058_CODE = "dental_form_058"
FORM_058_RENDERER = "form-058-draft-v4"


def find_form_058_draft(source):
    return MedicalDocumentArtifact.objects.select_related("version").filter(
        version__document__encounter_id=source.encounter_id,
        version__document__business_id=source.encounter.business_id,
        version__document__template_code=FORM_058_CODE, version__source_version=source,
        format="pdf", language="ru", rendition="draft",
    ).order_by("-version__revision").first()


def build_form_058_data(*, context, tooth_findings):
    """Build the common data for preview and PDF from captured sources."""
    identity = context["patient_identity"]
    demographics = identity["demographics"]
    address = ", ".join(demographics[field] for field in
        ("region", "district", "locality", "street", "house", "apartment") if demographics.get(field))
    profile = {field: demographics.get(field) for field in (*REQUIRED_PROFILE_FIELDS, *OPTIONAL_PROFILE_FIELDS)}
    profile.update(full_name=identity["full_name"], iin=identity["iin"],
                   address=address or demographics.get("address"))
    clinical = context["clinical"]
    source = context["encounter_source"]
    statuses = {
        "patient": {field: "filled" if (value or "").strip() else
                    "missing" if field in REQUIRED_PROFILE_FIELDS else "optional"
                    for field, value in profile.items()},
        "clinical": {field: _form_058_clinical_status(clinical, field) for field in CLINICAL_FIELDS},
        "source": {"record_number": "filled" if source["record_number"].strip() else "missing",
                   "doctor": "filled" if context["doctor"]["name"].strip() else "missing"},
    }
    counts = dict.fromkeys(("filled", "missing", "not_applicable", "optional"), 0)
    missing_fields = []
    for group, fields in statuses.items():
        for field, status in fields.items():
            counts[status] += 1
            if status == "missing":
                missing_fields.append(f"{group}.{field}")
    return {
        "profile": profile,
        "source": source,
        "doctor": context["doctor"],
        "business": context["business"],
        "branch": context["branch"],
        "clinical": clinical,
        "tooth_findings": tooth_findings,
        "tooth_count": len({finding["tooth"] for finding in tooth_findings}),
        "field_statuses": statuses,
        "counts": counts,
        "missing_fields": missing_fields,
        "ready": not missing_fields,
    }


def _form_058_clinical_status(content, field):
    status = clinical_field_status(content, field)
    if status == "missing" and field == "recommendations":
        return "optional"
    if status == "not_applicable" and field in REQUIRED_CLINICAL_TEXT_FIELDS:
        return "missing"
    return status


@transaction.atomic
def collect_form_058_tooth_findings(*, actor, business_id, patient_id, finalized_at,
                                   appointment_id=None, participation_id=None):
    """Read the chart as of the source exam's recorded finalization time."""
    if finalized_at is None:
        raise ValueError("A finalized exam timestamp is required.")
    observations = []
    cursor = None
    while True:
        page = read_tooth_snapshot(
            actor=actor, business_id=business_id, patient_id=patient_id,
            appointment_id=appointment_id, participation_id=participation_id,
            as_of=finalized_at, completed_only=True,
            after_state_id=cursor,
        )
        observations.extend(page["observations"])
        cursor = page["next_after_state_id"]
        if cursor is None:
            return form_058_tooth_findings(observations)


def form_058_tooth_findings(observations):
    """Project authorized, versioned tooth observations into printable findings."""
    findings = []
    for row in observations:
        status = row.get("tooth_status")
        diagnosis = row.get("diagnosis", "").strip()
        observation = row["observation"].strip()
        if status in (None, "not_examined", "no_findings"):
            status = None
        if status is None and not (diagnosis or observation):
            continue
        findings.append({
            "tooth": row["tooth"],
            "surface": row["surface"],
            "status": status,
            "diagnosis": diagnosis,
            "observation": observation,
            "source_history_id": row["history_id"],
        })
    return sorted(findings, key=lambda finding: (int(finding["tooth"]), finding["surface"]))
