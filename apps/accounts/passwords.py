from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils.translation import gettext as _
from rest_framework import serializers


def enforce_password_policy(password, *, user=None):
    """Apply the configured Django password policy with DRF-safe field errors."""
    errors = []
    if not any(character.isalpha() for character in password) or not any(character.isdecimal() for character in password):
        errors.append(_("The password must contain at least one letter and one digit."))
    if any(character.isspace() or character == "\ufeff" for character in password):
        errors.append(_("The password must not contain whitespace."))
    try:
        validate_password(password, user=user)
    except DjangoValidationError as exc:
        errors.extend(exc.messages)
    if errors:
        raise serializers.ValidationError(errors)
    return password
