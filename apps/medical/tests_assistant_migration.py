from django.db import connection
from django.db.migrations.exceptions import IrreversibleError
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from django.utils import timezone
from apps.notifications.models import Notification

from .models import AppointmentAssistant
from . import tests_assistant_models as fixtures


class AssistantMigrationTests(TransactionTestCase):
    def setUp(self):
        fixtures.AssistantInvitationIntegrityTests.setUpTestData.__func__(self)
        self.leaves = MigrationExecutor(connection).loader.graph.leaf_nodes()
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(self.leaves))

    invitation = fixtures.AssistantInvitationIntegrityTests.invitation

    def test_notification_link_prevents_destructive_reverse(self):
        notice = Notification.objects.create(business=self.business, recipient=self.assistant,
            channel="system", category="system", kind="work", text="", send_at=timezone.now(), status="sent")
        item = self.invitation(assignment=self.assistant_role, invitation_notification=notice)
        item.save()
        with self.assertRaisesMessage(IrreversibleError, "Assistant notification links exist"):
            MigrationExecutor(connection).migrate([("medical", "0041_appointment_assistant")])
        link = AppointmentAssistant.objects.values_list("invitation_notification_id", flat=True).get(pk=item.pk)
        self.assertEqual(link, notice.pk)

    def test_empty_roundtrip_preserves_existing_appointment_and_patient(self):
        appointment_id, patient_id = self.appointment.pk, self.patient.pk
        MigrationExecutor(connection).migrate([("medical", "0040_document_review_confirmation")])
        MigrationExecutor(connection).migrate(self.leaves)
        self.appointment.refresh_from_db()
        self.patient.refresh_from_db()
        self.assertEqual((self.appointment.pk, self.patient.pk), (appointment_id, patient_id))
        item = self.invitation()
        item.full_clean()
        item.save()

    def test_history_prevents_destructive_reverse(self):
        item = self.invitation(assignment=self.assistant_role)
        item.save()
        with self.assertRaisesMessage(IrreversibleError, "Assistant invitation history exists"):
            MigrationExecutor(connection).migrate([("medical", "0040_document_review_confirmation")])
        self.assertTrue(AppointmentAssistant.objects.filter(pk=item.pk).exists())

    def test_pending_accepted_and_closed_invitations_keep_the_employee_and_audit_links(self):
        from datetime import timedelta
        from apps.accounts.models import User
        from apps.branches.models import BranchAccess
        from apps.businesses.models import BusinessMember, RolePermission
        from apps.medical.assistant_access import assert_assistant_appointment_basis
        from apps.medical.models import MedicalRoleAssignment
        from rest_framework.exceptions import PermissionDenied

        # Reconstruct legacy rows at the last schema before individual grants.
        before = [("medical", "0069_dental_record_numbers"), ("businesses", "0021_colleague_access")]
        executor = MigrationExecutor(connection)
        executor.migrate(before)
        old = executor.loader.project_state(before).apps
        LegacyInvite = old.get_model("medical", "AppointmentAssistant")
        BusinessMember.objects.filter(pk=self.assistant_member.pk).update(staff_position="", crm_access={})
        self.assistant_role.branches.add(self.first)
        BranchAccess.objects.create(member=self.assistant_member, all_branches=True)
        role = self.assistant_role.business_role
        RolePermission.objects.create(business_role=role, resource="medical_records", action="view", scope="own")
        allowed = []
        issued_at = timezone.now() - timedelta(minutes=5)
        for state in ("pending", "active", "ended"):
            user = self.assistant
            member = self.assistant_member
            assignment = self.assistant_role
            if state != "active":
                user = User.objects.create_user(username="history-" + state, email=state+"@history.example")
                member = BusinessMember.objects.create(user=user, business=self.business)
                BranchAccess.objects.create(member=member, all_branches=True)
                assignment = MedicalRoleAssignment.objects.create(member=member, business_role=role,
                    kind="assistant", granted_by=self.owner, all_branches=True)
            invitation = LegacyInvite.objects.create(business_id=self.business.pk, assignment_id=assignment.pk,
                patient_id=self.patient.pk, appointment_id=self.appointment.pk, branch_id=self.first.pk,
                invited_by_id=self.doctor.pk, primary_clinician_id=self.member.pk, state=state,
                invited_at=issued_at, accepted_at=issued_at if state != "pending" else None,
                closed_at=timezone.now() if state == "ended" else None)
            allowed.append((user, member.pk, assignment.pk, invitation.pk, state))
        MigrationExecutor(connection).migrate(self.leaves)
        for user, employee, historical_link, pk, state in allowed:
            row = AppointmentAssistant.objects.get(pk=pk)
            self.assertEqual((row.assistant_id, row.assignment_id, row.state), (employee, historical_link, state))
            current = BusinessMember.objects.get(pk=employee)
            self.assertEqual(current.staff_position, "assistant")
            self.assertEqual(current.crm_access["medical_records"]["view"], "own")
            params = dict(actor=user, business=self.business, appointment_id=self.appointment.pk,
                          patient_id=self.patient.pk, invitation_id=pk)
            if state == "active":
                self.assertEqual(assert_assistant_appointment_basis(**params).member_id, employee)
            else:
                with self.assertRaises(PermissionDenied):
                    assert_assistant_appointment_basis(**params)

    def test_new_invitations_cannot_be_lost_on_rollback(self):
        item = self.invitation()
        item.save()
        with self.assertRaisesMessage(IrreversibleError, "New assistant invitations"):
            MigrationExecutor(connection).migrate([("medical", "0069_dental_record_numbers")])
        self.assertEqual(AppointmentAssistant.objects.get(pk=item.pk).assistant_id, self.assistant_member.pk)
