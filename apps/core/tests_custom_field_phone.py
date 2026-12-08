from django.test import SimpleTestCase
from rest_framework.exceptions import ValidationError

from apps.core.custom_fields import validate_custom_field_value
from apps.core.models import CustomFieldDefinition


class CustomFieldPhoneTests(SimpleTestCase):
    def test_phone_rejects_values_without_digits(self):
        definition = CustomFieldDefinition(field_type="phone")
        for value in ("abc", " +()- ", "   "):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                validate_custom_field_value(definition=definition, value_json={"value": value})

    def test_phone_preserves_format_and_optional_clearing(self):
        definition = CustomFieldDefinition(field_type="phone")
        for value in ("+7 (700) 123-45-67", "123", "", None):
            with self.subTest(value=value):
                result = validate_custom_field_value(definition=definition, value_json={"value": value})
                self.assertEqual(result, {"value": value})
