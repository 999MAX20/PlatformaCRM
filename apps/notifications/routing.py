from django.db.models import F, Q
from django.utils import timezone

from apps.businesses.models import BusinessMember
from apps.notifications.models import Notification, NotificationPreference


SALES_WORK_GRANT = "receive_sales"
OPERATIONS_GRANT = "receive_operations"
TECHNICAL_GRANT = "receive_technical"
MANAGEMENT_GRANT = "receive_management"


def create_staff_notification(
    *,
    business,
    text,
    category=Notification.Categories.SALES,
    priority=Notification.Priorities.NORMAL,
    channel=Notification.Channels.SYSTEM,
    action_url="",
    action_label="Открыть",
    client=None,
    appointment=None,
    preferred_user=None,
    grant=SALES_WORK_GRANT,
    exclude_owner=True,
    fallback_to_owner=True,
    event_code="",
):
    recipients = resolve_notification_recipients(
        business=business,
        preferred_user=preferred_user,
        grant=grant,
        exclude_owner=exclude_owner,
        fallback_to_owner=fallback_to_owner,
    )
    recipients = filter_notification_recipients(
        business=business,
        users=recipients,
        category=category,
        priority=priority,
    )
    notifications = [
        Notification(
            business=business,
            recipient=user,
            client=client,
            appointment=appointment,
            channel=channel,
            category=category,
            priority=priority,
            text=text,
            event_code=event_code,
            send_at=timezone.now(),
            status=Notification.Statuses.PENDING,
            action_url=action_url,
            action_label=action_label,
        )
        for user in recipients
    ]
    return Notification.objects.bulk_create(notifications)


def filter_notification_recipients(*, business, users, category, priority):
    if priority in {Notification.Priorities.HIGH, Notification.Priorities.URGENT}:
        return users
    if not users:
        return []
    from .categories import LEGACY_CATEGORY
    categories = {category, LEGACY_CATEGORY.get(category, category)}
    preferences = {
        (user_id, key): enabled for user_id, key, enabled in
        NotificationPreference.objects.filter(
            business=business,
            user__in=users,
            category__in=categories,
        ).values_list("user_id", "category", "in_app_enabled")
    }
    return [user for user in users if preferences.get((user.id, category),
        preferences.get((user.id, LEGACY_CATEGORY.get(category)), True))]


def resolve_notification_recipients(*, business, preferred_user=None, grant=SALES_WORK_GRANT, exclude_owner=True, fallback_to_owner=True):
    memberships = BusinessMember.objects.select_related("user").filter(business=business, is_active=True)
    granted = Q(**{f"crm_access__notifications__{grant}": "business"})
    if grant == MANAGEMENT_GRANT:
        granted |= Q(user_id=F("business__owner_id"))
    memberships = memberships.filter(granted)
    if exclude_owner:
        memberships = memberships.exclude(user_id=business.owner_id)
    if preferred_user and (membership := memberships.filter(user=preferred_user).first()):
        return [membership.user]
    users = [membership.user for membership in memberships.order_by("id")]
    if users:
        return users
    if fallback_to_owner and business.owner_id:
        return [business.owner]
    return []
