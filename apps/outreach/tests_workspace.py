import hashlib
import hmac
import json
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.bots.models import Bot, BotChannel
from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from apps.branches.models import Branch, BranchAccess
from apps.clients.models import Client
from apps.core.models import ImportJob
from apps.integrations.whatsapp_credentials import store_whatsapp_access_token
from apps.notifications.delivery import deliver_notification
from apps.notifications.models import Notification
from apps.outreach.models import OutreachCampaign, OutreachConsent, OutreachRecipient, OutreachTemplate


class ServiceCampaignWorkspaceTests(TestCase):
    root = "/api/outreach/campaigns/"
    body = "Hello, {client_name}! The clinic hours have changed."
    templates = {"test-sender": {"service_hours": {"en": body}}}
    signing_key = "synthetic-outreach-signing-key-for-tests-only"

    def setUp(self):
        self.owner = User.objects.create_user(username="campaign-owner", email="owner@outreach.test")
        self.business = Business.objects.create(owner=self.owner, name="Campaign clinic", slug="campaign-clinic")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.client = self.patient("A Patient", "+7 (701) 200 00 01", "opted_in")
        self.template = OutreachTemplate.objects.create(business=self.business, name="Hours", channel="whatsapp",
            body=self.body, external_template_name="service_hours", language_code="en", is_approved=True)
        self.sender = BotChannel.objects.create(bot=Bot.objects.create(business=self.business, name="WhatsApp"),
            channel="whatsapp", status="active", external_id="test-sender",
            config_json={"provider_mode": "meta_cloud", "display_phone_number": "+7 (700) 000-00-01"})

    def patient(self, name, phone, consent):
        client = Client.objects.create(business=self.business, full_name=name, phone=phone)
        if consent:
            OutreachConsent.objects.create(business=self.business, client=client, channel="whatsapp", status=consent)
        return client

    def draft(self, **changes):
        return self.api.post(f"{self.root}workspace-draft/?business={self.business.pk}", {
            "name": "Service announcement", "client_ids": [self.client.pk], "message_text": self.body,
            "template": self.template.pk, **changes,
        }, format="json")

    def launch(self, draft, ids, audience_revision=None, message_revision=None):
        audience_revision = audience_revision or self.preview(client_ids=draft["draft_client_ids"]).data["audience_revision"]
        message_revision = message_revision or self.message_preview(
            client_ids=draft["draft_client_ids"], template=draft["template"], message_text=draft["message_text"],
        ).data["message_revision"] or "0" * 64
        return self.api.post(f"{self.root}{draft['id']}/workspace-launch/", {
            "revision": draft["updated_at"], "eligible_ids": ids, "audience_revision": audience_revision,
            "message_revision": message_revision,
        }, format="json")

    def preview(self, **options):
        return self.api.post(f"{self.root}workspace-audience/?business={self.business.pk}", options, format="json")

    def message_preview(self, **options):
        return self.api.post(f"{self.root}workspace-message-preview/?business={self.business.pk}", {
            "client_ids": [self.client.pk], "recipient": self.client.pk, "template": self.template.pk,
            "message_text": self.body, **options,
        }, format="json")

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True)
    @patch("apps.outreach.workspace.has_whatsapp_access_token", return_value=True)
    @patch("apps.notifications.delivery.send_message")
    def test_message_preview_uses_selected_recipient_and_discloses_only_sender_number(self, send, _credentials):
        second = self.patient("B Patient", "+77012000002", None)
        response = self.message_preview(client_ids=[self.client.pk, second.pk], recipient=second.pk)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual(response.data["blockers"], [])
        self.assertEqual(response.data["message"], self.body.replace("{client_name}", "B Patient"))
        self.assertEqual(response.data["recipient"]["whatsapp_tail"], "0002")
        self.assertEqual(response.data["sender"], {"number": "+77000000001"})
        self.assertEqual(response.data["template"], {"name": "Hours", "code": "service_hours", "language": "en", "approved": True})
        self.assertTrue(response.data["message_revision"])
        self.assertFalse(OutreachCampaign.objects.exists())
        self.assertFalse(OutreachRecipient.objects.exists())
        self.assertFalse(Notification.objects.exists())
        send.assert_not_called()

    def test_message_preview_guards_recipient_and_allows_text_only_draft(self):
        other_owner = User.objects.create_user(username="other-preview-owner", email="outsider@outreach.test")
        other = Business.objects.create(owner=other_owner, name="Other preview", slug="other-preview")
        foreign = Client.objects.create(business=other, full_name="Foreign preview")
        refused = self.patient("Refused", "+77012000003", "opted_out")
        unselected = self.patient("Unselected", "+77012000004", None)
        for contact in (foreign, refused):
            self.assertEqual(self.message_preview(client_ids=[contact.pk], recipient=contact.pk).status_code, 400)
        self.assertEqual(self.message_preview(recipient=unselected.pk).status_code, 400)
        response = self.message_preview(template=None, message_text="Hello {{clinic}}.\n{client_name}")
        self.assertEqual(response.data["message"], "Hello {clinic}.\nA Patient")
        self.assertIsNone(response.data["message_revision"])
        self.assertIn("no_template", response.data["blockers"])
        self.assertIn("no_sender", response.data["blockers"])
        invalid = self.message_preview(template=None, message_text="Hello {phone}")
        self.assertIn("invalid_message", invalid.data["blockers"])
        self.assertIsNone(invalid.data["message"])
        self.api.force_authenticate(other_owner)
        self.assertEqual(self.message_preview().status_code, 400)
        BusinessMember.objects.create(business=self.business, user=other_owner, role=BusinessMember.Roles.SPECIALIST)
        self.assertEqual(self.message_preview().status_code, 403)

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True)
    @patch("apps.outreach.workspace.has_whatsapp_access_token", return_value=True)
    @patch("apps.notifications.delivery.send_message")
    def test_review_blocks_drift_and_worker_rejects_renamed_recipient(self, send, _credentials):
        draft = self.draft().data
        reviewed = self.message_preview().data["message_revision"]
        self.sender.config_json["display_phone_number"] = ""
        self.sender.save(update_fields=["config_json"])
        self.assertIn("no_sender_number", self.message_preview().data["blockers"])
        self.sender.config_json["display_phone_number"] = "+77000000002"
        self.sender.save(update_fields=["config_json"])
        self.assertEqual(self.launch(draft, [self.client.pk], message_revision=reviewed).status_code, 400)
        reviewed = self.message_preview().data["message_revision"]
        self.client.full_name = "Renamed before launch"
        self.client.save(update_fields=["full_name"])
        self.assertEqual(self.launch(draft, [self.client.pk], message_revision=reviewed).status_code, 400)
        altered = self.message_preview(message_text="Outdated template")
        self.assertIn("template_changed", altered.data["blockers"])
        self.assertIsNone(altered.data["message_revision"])
        self.assertFalse(Notification.objects.filter(category="outreach").exists())
        response = self.launch(draft, [self.client.pk])
        self.assertEqual(response.status_code, 200, response.data)
        notification = Notification.objects.get(category="outreach", channel="whatsapp")
        self.assertIn("Renamed before launch", notification.text)
        Notification.objects.filter(pk=notification.pk).update(send_at=timezone.now())
        self.client.full_name = "Renamed after launch"
        self.client.save(update_fields=["full_name"])
        notification.refresh_from_db()
        deliver_notification(notification)
        notification.refresh_from_db()
        self.assertEqual(notification.status, Notification.Statuses.FAILED)
        send.assert_not_called()

    def test_draft_can_be_reopened_and_exact_selection_replaced(self):
        first = self.draft(template=None)
        self.assertEqual(first.status_code, 201, first.data)
        self.assertNotIn("require_opt_in", first.data)
        self.assertFalse(OutreachCampaign.objects.get(pk=first.data["id"]).require_opt_in)
        other = self.patient("B Patient", "+77012000002", "opted_in")
        url = f"{self.root}{first.data['id']}/"
        self.assertEqual(self.api.get(url).data["draft_client_ids"], [self.client.pk])
        self.assertNotIn("require_opt_in", self.api.get(url, {"workspace": "service"}).data)
        service_list = self.api.get(self.root, {"workspace": "service"}).data
        self.assertNotIn("require_opt_in", service_list["results"][0])
        updated = self.api.patch(f"{url}workspace-draft/", {"name": "Updated", "client_ids": [other.pk, other.pk],
            "template": self.template.pk, "message_text": self.body, "revision": first.data["updated_at"]}, format="json")
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertNotIn("require_opt_in", updated.data)
        self.assertEqual(updated.data["message_text"], self.body)
        self.assertEqual(self.api.get(url).data["draft_client_ids"], [other.pk])
        self.assertEqual(self.api.post(f"{url}prepare/", {"client_ids": [self.client.pk]}, format="json").status_code, 400)
        self.assertFalse(Notification.objects.filter(category="outreach").exists())

    def test_audience_allows_unmarked_and_unknown_but_excludes_duplicate_and_stop(self):
        duplicate = self.patient("Duplicate", "87012000001", "opted_in")
        no_consent = self.patient("No consent", "+77012000003", None)
        unknown = self.patient("Unknown", "+77012000004", "unknown")
        missing = self.patient("No number", "", "opted_in")
        selected = self.preview(client_ids=[self.client.pk, duplicate.pk, no_consent.pk, unknown.pk, missing.pk])
        self.assertEqual(selected.status_code, 200, selected.data)
        self.assertEqual([row["reason"] for row in selected.data["selected"]], ["", "duplicate", "", "", "missing_number"])
        OutreachConsent.objects.filter(client=duplicate).update(status="opted_out")
        self.assertEqual(self.preview(client_ids=[self.client.pk]).data["selected"][0]["reason"], "opted_out")

    def test_exact_patient_lookup_accepts_new_patient_and_checks_already_selected_numbers(self):
        duplicate = self.patient("Different name", "87012000001", "opted_in")
        response = self.preview(client=duplicate.pk, client_ids=[self.client.pk])
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["clients"], [{
            "id": duplicate.pk, "name": duplicate.full_name, "branch": None,
            "reason": "duplicate", "whatsapp_tail": "0001", "source": "manual",
        }])
        self.assertEqual(response.data["selected"][0]["reason"], "")
        self.assertEqual(self.preview(client=self.client.pk, client_ids=[duplicate.pk]).data["clients"][0]["reason"], "duplicate")
        fresh = self.patient("New patient", "+77012000022", None)
        self.assertEqual(self.preview(client=fresh.pk).data["clients"][0]["reason"], "")
        fresh.is_archived = True
        fresh.save(update_fields=["is_archived"])
        self.assertEqual(self.preview(client=fresh.pk).data["clients"], [])
        self.assertFalse(Notification.objects.filter(category="outreach").exists())

    def test_audience_filters_visible_contacts_without_dropping_selected_ones(self):
        patient = self.patient("Website", "+77012000003", None)
        patient.source = Client.Sources.WEBSITE
        patient.save(update_fields=["source"])
        result = self.preview(source="website", client_ids=[self.client.pk]).data
        self.assertEqual([(item["id"], item["source"]) for item in result["clients"]], [(patient.pk, "website")])
        self.assertEqual([item["id"] for item in result["selected"]], [self.client.pk])
        self.assertEqual(result["unavailable_ids"], [])
        self.assertEqual(self.preview(source="unrecognized").status_code, 400)

    def preview_contact_import(self, data, extension="csv", business=None):
        content_type = "text/csv" if extension == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        return self.api.post(f"{self.root}workspace-contact-import-preview/?business={business or self.business.pk}", {
            "file": SimpleUploadedFile(f"contacts.{extension}", data, content_type=content_type),
        }, format="multipart")

    @override_settings(IMPORT_PREVIEW_ROWS=2)
    @patch("apps.core.import_workspace.uploads.scan_stream", return_value=SimpleNamespace(clean=True))
    def test_contact_import_preview_checks_whole_file_without_saving(self, _scanner):
        self.patient("Shared phone", "87012000001", None)
        remote = self.patient("WhatsApp identity", "", None)
        remote.whatsapp_id = "77012000003"
        remote.save(update_fields=["whatsapp_id"])
        another = User.objects.create_user(username="contact-import-another")
        foreign = Business.objects.create(owner=another, name="Foreign book", slug="foreign-book")
        Client.objects.create(business=foreign, full_name="Foreign number", phone="+77012000008")
        result = self.preview_contact_import(
            b"name,phone\nShared,+77012000001\nSecond,87012000001\nWhatsApp,+77012000003\n"
            b"Invalid,+7701abc2000009\nForeign,+77012000008\n")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result["Cache-Control"], "private, no-store")
        self.assertEqual(result.data["counts"], {"multiple_matches": 1, "duplicate_file": 1, "existing": 1, "invalid_number": 1, "new": 1})
        self.assertEqual(result.data["total"], 5)
        self.assertEqual([row["matches"] for row in result.data["rows"]], [2, 2])
        self.assertNotIn("77012000001", str(result.data))
        self.assertEqual(Client.objects.count(), 4)
        self.assertFalse(ImportJob.objects.exists())
        self.assertFalse(Notification.objects.exists())
        self.assertEqual(self.preview_contact_import(b"name\nNo phone\n").status_code, 400)
        self.assertEqual(self.preview_contact_import(b"name,phone\nForeign,+77012000008\n", business=foreign.pk).status_code, 400)

    @patch("apps.core.import_workspace.uploads.scan_stream", return_value=SimpleNamespace(clean=True))
    def test_contact_import_preview_checks_permissions_and_repeat_across_xlsx_sheets(self, _scanner):
        from openpyxl import Workbook

        workbook = Workbook()
        for sheet in (workbook.active, workbook.create_sheet("More contacts")):
            sheet.append(["Name", "Phone number"])
            sheet.append(["New patient", "+77012000011"])
        stream = BytesIO()
        workbook.save(stream)
        response = self.preview_contact_import(stream.getvalue(), extension="xlsx")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["counts"], {"new": 1, "duplicate_file": 1})
        self.assertEqual(response.data["rows"][0]["sheet"], "More contacts")

        member = User.objects.create_user(username="contacts-read-only")
        role = BusinessRole.objects.create(business=self.business, name="Read-only contacts")
        BusinessMember.objects.create(business=self.business, user=member, role="marketer", business_role=role)
        RolePermission.objects.create(business_role=role, resource="clients", action="create", scope="none", is_allowed=False)
        self.api.force_authenticate(member)
        self.assertEqual(self.preview_contact_import(b"name,phone\nTest,+77012000001\n").status_code, 403)

    def test_cross_business_and_revoked_role_cannot_save_or_read_audience(self):
        employee = User.objects.create_user(username="campaign-other-owner", email="other@outreach.test")
        other_business = Business.objects.create(owner=employee, name="Other", slug="campaign-other")
        foreign = Client.objects.create(business=other_business, full_name="Foreign")
        self.assertEqual(self.draft(client_ids=[foreign.pk]).status_code, 400)
        self.assertEqual(self.preview(client_ids=[foreign.pk]).data["selected"], [])
        self.assertEqual(self.preview(client=foreign.pk).data["clients"], [])
        draft = self.draft().data
        self.api.force_authenticate(employee)
        self.assertEqual(self.api.get(f"{self.root}{draft['id']}/").status_code, 404)
        role = BusinessRole.objects.create(business=self.business, name="No campaign management")
        member = BusinessMember.objects.create(business=self.business, user=employee, role="marketer", business_role=role)
        RolePermission.objects.create(business_role=role, resource="notifications", action="manage", scope="none", is_allowed=False)
        self.assertEqual(self.draft().status_code, 403)
        member.is_active = False
        member.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(f"{self.root}{draft['id']}/").status_code, 404)

    def test_branch_scope_filters_contacts_and_draft_ownership(self):
        branch = Branch.objects.create(business=self.business, name="Outside grant")
        actor = User.objects.create_user(username="branch-marketer", email="branch@outreach.test")
        member = BusinessMember.objects.create(business=self.business, user=actor, role="marketer", crm_access={
            "notifications": {"view": "business", "manage": "business", "outreach": "business"},
            "clients": {"view": "business"},
        })
        BranchAccess.objects.create(member=member, all_branches=False)
        self.api.force_authenticate(actor)
        self.assertEqual(self.preview().data["clients"], [])
        self.assertEqual(self.preview(client=self.client.pk).data["clients"], [])
        self.assertEqual(self.preview(branch=branch.pk).status_code, 403)
        self.assertEqual(self.draft().status_code, 400)

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True)
    @patch("apps.outreach.workspace.has_whatsapp_access_token", return_value=True)
    @patch("apps.notifications.delivery.send_message", return_value={"ok": True, "message_id": "synthetic-receipt"})
    def test_confirm_rechecks_refusal_and_worker_rejects_changed_address(self, send, _credentials):
        second = self.patient("B Patient", "+77012000002", "opted_in")
        draft = self.draft(client_ids=[self.client.pk, second.pk]).data
        self.assertTrue(self.preview(template=self.template.pk).data["template_ready"])
        reviewed = self.preview(client_ids=[self.client.pk, second.pk]).data["audience_revision"]
        OutreachConsent.objects.filter(client=second).update(status="opted_out")
        self.assertEqual(self.launch(draft, [self.client.pk, second.pk], reviewed).status_code, 400)
        self.assertFalse(Notification.objects.filter(category="outreach").exists())
        OutreachConsent.objects.filter(client=second).update(status="opted_in")
        second.phone = "+77012000008"
        second.save(update_fields=["phone"])
        self.assertEqual(self.launch(draft, [self.client.pk, second.pk], reviewed).status_code, 400)
        response = self.launch(draft, [self.client.pk, second.pk])
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(self.launch(draft, [self.client.pk, second.pk]).data["replayed"])
        notifications = Notification.objects.filter(category="outreach", channel="whatsapp")
        self.assertEqual(notifications.count(), 2)
        notifications.update(send_at=timezone.now())
        deliver_notification(notifications.get(client=self.client))
        second.phone = "+77012000009"
        second.save(update_fields=["phone"])
        deliver_notification(notifications.get(client=second))
        send.assert_called_once()
        self.assertEqual(send.call_args.args[1], "77012000001")
        self.assertEqual(send.call_args.kwargs["payload"]["template_parameters"], ["A Patient"])
        self.assertEqual(notifications.get(client=second).status, Notification.Statuses.FAILED)

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True)
    @patch("apps.outreach.workspace.has_whatsapp_access_token", return_value=True)
    @patch("apps.notifications.delivery.send_message", return_value={"ok": True, "message_id": "synthetic-receipt"})
    def test_old_draft_queues_without_opt_in_and_worker_honors_late_refusals(self, send, _credentials):
        unmarked = self.patient("Unmarked", "+77012000002", None)
        late_refusal = self.patient("Refuses later", "+77012000003", None)
        alias_target = self.patient("Alias target", "+77012000004", "unknown")
        refused = self.patient("Already refused", "+77012000005", "opted_out")
        ids = [unmarked.pk, late_refusal.pk, alias_target.pk]
        draft = self.draft(client_ids=[*ids, refused.pk]).data
        OutreachCampaign.objects.filter(pk=draft["id"]).update(require_opt_in=True)

        review = self.message_preview(client_ids=draft["draft_client_ids"], recipient=unmarked.pk)
        self.assertEqual(review.status_code, 200, review.data)
        response = self.launch(draft, ids, message_revision=review.data["message_revision"])
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["notifications"], 3)
        self.assertFalse(OutreachCampaign.objects.get(pk=draft["id"]).require_opt_in)
        notifications = Notification.objects.filter(category="outreach", channel="whatsapp")
        self.assertCountEqual(notifications.values_list("client_id", flat=True), ids)

        OutreachConsent.objects.create(business=self.business, client=late_refusal, channel="whatsapp", status="opted_out")
        self.patient("Refused alias", "87012000004", "opted_out")
        notifications.update(send_at=timezone.now())
        deliver_notification(notifications.get(client=late_refusal))
        deliver_notification(notifications.get(client=alias_target))
        send.assert_not_called()
        self.assertEqual(notifications.get(client=late_refusal).status, Notification.Statuses.CANCELLED)
        self.assertEqual(notifications.get(client=alias_target).status, Notification.Statuses.FAILED)

        deliver_notification(notifications.get(client=unmarked))
        send.assert_called_once()
        self.assertEqual(send.call_args.args[1], "77012000002")

    def test_missing_provider_verification_and_stale_revision_prevent_queue(self):
        draft = self.draft().data
        self.assertEqual(self.launch(draft, [self.client.pk]).status_code, 400)
        OutreachCampaign.objects.filter(pk=draft["id"]).update(updated_at=timezone.now())
        self.assertEqual(self.launch(draft, [self.client.pk]).status_code, 400)
        self.assertFalse(Notification.objects.filter(category="outreach").exists())

    def _queue_service_message(self):
        store_whatsapp_access_token(self.sender, "synthetic-outreach-token")
        draft = self.draft().data
        response = self.launch(draft, [self.client.pk])
        self.assertEqual(response.status_code, 200, response.data)
        return draft["id"], Notification.objects.get(category="outreach", channel="whatsapp")

    def _post_receipt(self, status, *, correlation=None, phone="test-sender", address="77012000001", message_id="wamid.campaign"):
        item = {"id": message_id, "status": status, "recipient_id": address}
        if correlation:
            item["biz_opaque_callback_data"] = correlation
        value = {"metadata": {"phone_number_id": phone}, "statuses": [item]}
        body = json.dumps({"object": "whatsapp_business_account", "entry": [{"changes": [{"value": value}]}]}).encode()
        signature = hmac.new(self.signing_key.encode(), body, hashlib.sha256).hexdigest()
        response = self.api.generic("POST", "/api/integrations/whatsapp/webhook/", body, content_type="application/json",
            HTTP_X_HUB_SIGNATURE_256=f"sha256={signature}")
        self.assertEqual(response.status_code, 200, response.data)
        return response.data["processed"]

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True,
        WHATSAPP_APP_SECRET=signing_key, WHATSAPP_GRAPH_BASE_URL="https://graph.facebook.com")
    @patch("apps.integrations.providers.whatsapp.urllib_request.urlopen")
    def test_cloud_receipts_update_campaign_without_downgrading_or_crossing_scope(self, http):
        campaign_id, notification = self._queue_service_message()
        http.return_value.__enter__.return_value.read.return_value = b'{"messages":[{"id":"wamid.campaign"}]}'
        self.assertEqual(deliver_notification(notification)["status"], "sent")
        notification.refresh_from_db()
        self.assertEqual(notification.provider_reference, "wamid.campaign")
        self.assertIsNone(notification.delivered_at)
        correlation = json.loads(http.call_args.args[0].data)["biz_opaque_callback_data"]
        self.assertEqual(correlation, f"outreach:{notification.provider_attempt_id}")
        outsider = User.objects.create_user(username="receipt-outsider", email="outside@receipt.test")
        other = Business.objects.create(owner=outsider, name="Other sender", slug="other-receipt")
        BotChannel.objects.create(bot=Bot.objects.create(business=other, name="Other"), channel="whatsapp",
            status="active", external_id="other-receipt", config_json={"provider_mode": "meta_cloud"})
        self.assertEqual(self._post_receipt("read", correlation=correlation, phone="other-receipt"), 0)
        self.assertEqual(self._post_receipt("read", correlation=correlation, address="77012000002"), 0)
        self.assertEqual(self._post_receipt("read", correlation=correlation, message_id="wrong-id"), 0)
        self.assertEqual(self._post_receipt("failed"), 1)
        stats = self.api.get(f"{self.root}{campaign_id}/stats/").data
        self.assertEqual((stats["sent"], stats["failed"], stats["delivered"], stats["read"]), (0, 1, 0, 0))
        self.assertEqual(self._post_receipt("read", correlation=correlation), 1)
        self.assertEqual(self._post_receipt("read", correlation=correlation), 0)
        self.assertEqual(self._post_receipt("delivered"), 0)
        self.assertEqual(self._post_receipt("failed"), 0)
        notification.refresh_from_db()
        self.assertIsNotNone(notification.delivered_at)
        stats = self.api.get(f"{self.root}{campaign_id}/stats/").data
        self.assertEqual((stats["sent"], stats["failed"], stats["delivered"], stats["read"]), (1, 0, 1, 1))
        http.assert_called_once()

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True,
        WHATSAPP_APP_SECRET=signing_key)
    @patch("apps.notifications.delivery.send_message")
    def test_receipt_arriving_before_send_response_is_preserved(self, send):
        campaign_id, notification = self._queue_service_message()

        def respond(*args, payload):
            self.assertEqual(self._post_receipt("delivered", correlation=payload["meta_attempt_id"]), 1)
            return {"ok": True, "provider_message_id": "wamid.campaign"}

        send.side_effect = respond
        deliver_notification(notification)
        notification.refresh_from_db()
        self.assertEqual(notification.provider_delivery_status, "delivered")
        self.assertEqual(notification.provider_reference, "wamid.campaign")
        self.assertEqual(self.api.get(f"{self.root}{campaign_id}/stats/").data["delivered"], 1)

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True)
    @patch("apps.notifications.delivery.send_message")
    def test_disabled_transport_stops_launch_and_existing_queue(self, send):
        campaign_id, notification = self._queue_service_message()
        with override_settings(WHATSAPP_ENABLED=False):
            self.assertIn("delivery_disabled", self.message_preview().data["blockers"])
            draft = self.draft().data
            self.assertEqual(self.launch(draft, [self.client.pk]).status_code, 400)
            self.assertEqual(deliver_notification(notification)["status"], "failed")
        send.assert_not_called()
        self.api.post(f"{self.root}{campaign_id}/refresh-status/", {})
        stats = self.api.get(f"{self.root}{campaign_id}/stats/").data
        self.assertEqual((stats["sent"], stats["failed"]), (0, 1))

    @override_settings(OUTREACH_SERVICE_WHATSAPP_TEMPLATES=templates, WHATSAPP_ENABLED=True)
    @patch("apps.notifications.delivery.send_message", return_value={"ok": True, "mock": True})
    def test_mock_result_is_not_counted_as_sent(self, send):
        _, notification = self._queue_service_message()
        self.assertEqual(deliver_notification(notification)["status"], "failed")
        notification.refresh_from_db()
        self.assertFalse(notification.provider_reference)
        send.assert_called_once()
