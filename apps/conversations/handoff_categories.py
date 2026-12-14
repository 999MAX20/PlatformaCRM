from django.db.models import Case, CharField, Q, Value, When


REASONS = {
    "customer": Q(ai_safety_state__reason="human_request"),
    "rule": Q(ai_safety_state__reason="configured_handoff"),
    "missing_data": Q(ai_safety_state__reason="missing_public_fact") | Q(
        ai_safety_state__reason="information_consent", ai_safety_state__source_reason="missing_public_fact",
    ) | Q(
        handoff_reason="The selected slot needs staff review.",
        metadata_json__auto_booking__reason__in=(
            "Conversation must be linked to a client before booking an appointment.",
            "Resource was not found in this business.",
            "Service was not found in this business.",
        ),
    ),
    "provider": Q(ai_safety_state__reason="information_consent",
                  ai_safety_state__source_reason="service_unavailable") | Q(handoff_reason__in=(
        "AI unavailable; manager review required.", "AI reply unavailable; manager review required.",
    )),
}


def inbox_handoff_category():
    return Case(*(When(condition, then=Value(category)) for category, condition in REASONS.items()),
                default=Value("other"), output_field=CharField())
