from .assistant_notifications import AssistantNotificationSource
from .participation_notifications import ParticipationNotificationSource
from .reception_notifications import ReceptionNotificationSource
from django.db.models import Q


class MedicalNotificationSource:
    category_filters = {
        "reception": Q(medical_reception_notice__isnull=False),
        "participation": Q(medical_participation_notice__isnull=False) | Q(medical_assistant_invitation__isnull=False),
    }
    sources = (ParticipationNotificationSource, AssistantNotificationSource, ReceptionNotificationSource)
    related_paths = tuple(path for source in sources for path in source.related_paths)

    @staticmethod
    def available_categories(actor, business):
        from rest_framework.exceptions import PermissionDenied
        from apps.core.domain_errors import ModuleDisabled
        from .role_access import assert_medical_role_permission
        result = []
        # Match the sources' permission boundaries: demographic access is not
        # a prerequisite for an assistant invitation or a participation notice.
        for resource, kinds, category in (
            ("medical_patients", ("reception", "head"), "reception"),
            ("medical_records", ("doctor", "head"), "reception"),
            ("medical_participation", ("doctor", "head"), "participation"),
            ("medical_records", ("assistant",), "participation"),
        ):
            try:
                role = assert_medical_role_permission(actor, business, resource, "view")
            except (PermissionDenied, ModuleDisabled):
                continue
            if role.kind in kinds and category not in result:
                result.append(category)
        return result

    @classmethod
    def filter_ids(cls, **kwargs):
        claimed, allowed = set(), set()
        for source in cls.sources:
            source_claimed, source_allowed = source.filter_ids(**kwargs)
            claimed.update(source_claimed)
            allowed.update(source_allowed)
        return claimed, allowed

    @classmethod
    def presentation(cls, notification):
        for source in cls.sources:
            result = source.presentation(notification)
            if result is not None:
                return result
        return None
