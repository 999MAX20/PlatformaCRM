"""Remove customer contact details from Inbox model input and diagnostic copies."""
import re


_CONTACT = re.compile(
    r"[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}"
    r"|(?<!\w)(?:\+?\d[ ()\-]*){9,14}\d(?!\w)"
)
_PRIVATE_FIELDS = {"phone", "phone_number", "email", "external_user_id", "whatsapp_sender_id",
                   "whatsapp_sender_name", "customer_name", "full_name", "booking_contact_encrypted"}


def without_contacts(value):
    if isinstance(value, str):
        return _CONTACT.sub("[contact]", value)
    if isinstance(value, dict):
        return {key: "[contact]" if key in _PRIVATE_FIELDS and item else without_contacts(item)
                for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [without_contacts(item) for item in value]
    return value
