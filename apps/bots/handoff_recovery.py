"""Clear timer fields retained for compatibility with existing conversations."""

RECOVERY_FIELDS = ["handoff_resume_started_at", "ai_resume_at", "ai_resume_actor"]


def cancel_recovery(current):
    current.handoff_resume_started_at = None
    current.ai_resume_at = None
    current.ai_resume_actor = None
