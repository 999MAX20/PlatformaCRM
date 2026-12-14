"""Extend the guarded page fixture with an actual completed encounter for the chart snapshot."""

import io
import json
import runpy
import sys
from contextlib import redirect_stdout
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

if "--reference" not in sys.argv:
    raise SystemExit("The reference patient is required")
# This fixture performs configure_browser_runtime() before importing Django models.
output = io.StringIO()
with redirect_stdout(output):
    fixture = runpy.run_path(str(Path(__file__).with_name("entity-pages-fixture.py")))
result = json.loads(output.getvalue().strip().splitlines()[-1])

from apps.medical.encounter_completion import complete_primary_encounter
from apps.medical.encounter_content import CLINICAL_FIELDS
from apps.medical.encounter_services import save_primary_encounter_draft
from apps.medical.tooth_services import save_primary_tooth_observation
from apps.scheduling.models import Appointment
from django.db import transaction

visit = fixture["appointment"]
encounter = fixture["encounter"]
patient = fixture["patient"]
scope = dict(actor=fixture["doctor"], business_id=visit.business_id, patient_id=patient.pk, encounter_id=encounter.pk)
with transaction.atomic():
    encounter.refresh_from_db()
    visit.refresh_from_db()
    patient.refresh_from_db()
    save_primary_tooth_observation(
        **scope, tooth=16, tooth_status="caries", observation="Чувствительность при накусывании",
        expected_patient_revision=patient.revision, expected_encounter_revision=encounter.revision,
        expected_tooth_revision=0, idempotency_key=str(uuid4()),
    )
    encounter.refresh_from_db()
    content = dict.fromkeys(CLINICAL_FIELDS, "Особенностей нет.")
    content.update(
        diagnosis="Кариес зуба 16", plan="Контрольный осмотр", allergies="Реакция на пенициллин",
        procedure_items=[dict(id=str(uuid4()), service_name=visit.service.name, service_id=visit.service_id,
                              description="Осмотр", duration_minutes=30, teeth=[16])],
    )
    save_primary_encounter_draft(
        **scope, expected_revision=encounter.revision, content=content, idempotency_key=str(uuid4()),
    )
    encounter.refresh_from_db()
    visit.refresh_from_db()
    with patch("django.utils.timezone.now", return_value=visit.end_at):
        complete_primary_encounter(
            **scope, expected_revision=encounter.revision, expected_appointment_updated_at=visit.updated_at,
            idempotency_key=str(uuid4()),
        )
    # Finalized work alone is not a live reading basis for an assigned doctor.
    # Keep this patient's completed snapshot and a separate follow-up with the same doctor.
    follow_up = Appointment.objects.create(
        business_id=visit.business_id, branch_id=visit.branch_id, client_id=visit.client_id,
        resource_id=visit.resource_id, service_id=visit.service_id,
        start_at=visit.start_at + timedelta(days=7), end_at=visit.end_at + timedelta(days=7),
        status="confirmed", booking_reason="Контрольный осмотр",
    )
    result["follow_up_id"] = follow_up.pk
print(json.dumps(result))
