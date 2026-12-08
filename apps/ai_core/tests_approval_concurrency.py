from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.db import connections
from django.test import TransactionTestCase, skipUnlessDBFeature
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_core.models import ApprovalRequest
from apps.businesses.models import Business
from apps.core.models import AuditLog


@skipUnlessDBFeature("has_select_for_update")
class ApprovalDecisionConcurrencyTests(TransactionTestCase):
    def test_approve_and_reject_commit_only_one_decision_and_audit(self):
        owner = User.objects.create_user(username="approval-owner", email="approval-owner@example.test")
        business = Business.objects.create(owner=owner, name="Approval clinic", slug="approval-clinic")
        approval = ApprovalRequest.objects.create(business=business, requested_by=owner,
                                                  action_type=ApprovalRequest.ActionTypes.AI_PIPELINE)
        together = Barrier(2)

        def decide(verb):
            try:
                api = APIClient()
                api.force_authenticate(owner)
                together.wait(timeout=15)
                return verb, api.post(f"/api/ai/approval-requests/{approval.pk}/{verb}/", format="json").status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = dict(pool.map(decide, ["approve", "reject"]))
        self.assertEqual(sorted(results.values()), [200, 400])
        approval.refresh_from_db()
        expected = ApprovalRequest.Statuses.APPROVED if results["approve"] == 200 else ApprovalRequest.Statuses.REJECTED
        self.assertEqual(approval.status, expected)
        self.assertEqual(bool(approval.approved_by_id), expected == ApprovalRequest.Statuses.APPROVED)
        self.assertEqual(bool(approval.rejected_by_id), expected == ApprovalRequest.Statuses.REJECTED)
        audit = AuditLog.objects.get(business=business, entity_type="ApprovalRequest", entity_id=str(approval.pk),
                                     metadata__kind="ai_approval_decision")
        self.assertEqual(audit.metadata["status"], expected)
