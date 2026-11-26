from apps.core.domain_errors import DomainAPIException


class PendingInvitationExists(DomainAPIException):
    status_code = 400
    error_code = "pending_invitation_exists"
    default_code = error_code
    default_detail = "A pending invitation already exists for this user."

    def __init__(self):
        super().__init__(errors={"non_field_errors": [self.default_detail]})
