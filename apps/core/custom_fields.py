from decimal import Decimal, InvalidOperation

from django.core.validators import URLValidator, validate_email
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework.exceptions import ValidationError

from apps.businesses.models import BusinessMember
from apps.core.models import CustomFieldDefinition, CustomFieldValue


def custom_field_entity_access(*, actor, business, entity_type, entity_id, action="update"):
    from django.apps import apps
    from apps.businesses.access import Actions, Resources, assert_can
    from apps.businesses.capabilities import assert_resource_enabled
    from apps.core.permissions import user_can_access_business
    from rest_framework.exceptions import PermissionDenied

    entities = {
        "client": ("clients.Client", Resources.CLIENTS),
        "lead": ("leads.Lead", Resources.LEADS),
        "deal": ("crm.Deal", Resources.DEALS),
        "appointment": ("scheduling.Appointment", Resources.APPOINTMENTS),
        "service": ("services.Service", Resources.SETTINGS),
        "specialist": ("scheduling.Resource", Resources.SETTINGS),
    }
    if not user_can_access_business(actor, business):
        raise PermissionDenied("Business is not available.")
    if entity_type not in entities or not str(entity_id).isdigit() or not 0 < int(entity_id) <= 9223372036854775807 or str(entity_id) != str(int(entity_id)):
        raise ValidationError({"entity_id": "CRM record is not available."})
    model_name, resource = entities[entity_type]
    entity = apps.get_model(model_name).objects.filter(business=business, pk=entity_id).first()
    if entity is None:
        raise ValidationError({"entity_id": "CRM record is not available."})
    if entity_type == "specialist" and entity.resource_type != "staff":
        raise ValidationError({"entity_id": "Select a specialist record."})
    assert_resource_enabled(business, resource)
    assert_can(actor, business, Resources.SETTINGS, Actions.VIEW)
    assert_can(actor, business, resource, Actions.VIEW, obj=entity)
    assert_can(actor, business, resource, action, obj=entity)
    return entity


def assert_custom_field_editable(definition, actor):
    from rest_framework.exceptions import PermissionDenied

    if not definition.is_active:
        raise ValidationError({"definition": "Inactive fields cannot be edited."})
    if not all(custom_field_role_allowed(definition, actor, action) for action in ("view", "edit")):
        raise PermissionDenied("You cannot edit this custom field.")


def scope_custom_field_values(queryset, *, actor):
    from django.db.models import CharField, Subquery
    from django.db.models.functions import Cast
    from apps.businesses.access import Resources
    from apps.core.crm_read_scope import readable_queryset, scope_entity_history
    from apps.core.permissions import accessible_businesses
    from apps.services.models import Service
    from apps.scheduling.models import Resource

    result = scope_entity_history(queryset.exclude(entity_type__in=["service", "specialist"]), actor=actor)
    for business in accessible_businesses(actor):
        for kind, entities in (("service", Service.objects.all()),
                               ("specialist", Resource.objects.filter(resource_type="staff"))):
            visible = readable_queryset(entities, actor=actor, business=business, resource=Resources.SETTINGS)
            ids = visible.order_by().annotate(entity_id_text=Cast("pk", CharField())).values("entity_id_text")
            result |= queryset.filter(business=business, definition__business=business,
                definition__entity_type=kind, entity_type=kind, entity_id__in=Subquery(ids))
    return result


def custom_field_role_allowed(definition, user, action):
    permissions = definition.permissions_json or {}
    ids = permissions.get(f"{action}_member_ids")
    if ids is None:
        # Fail closed if an old restriction is present without a migration result.
        return not permissions.get(f"{action}_roles") or (
            user and user.is_authenticated and definition.business.owner_id == user.id
        )
    business = definition.business
    if not user or not user.is_authenticated:
        return False
    if business.owner_id == user.id:
        return True
    return BusinessMember.objects.filter(business=business, user=user, is_active=True, pk__in=ids).exists()


def apply_invitation_custom_field_access(invitation, member):
    fields = CustomFieldDefinition.objects.select_for_update().filter(business_id=member.business_id).order_by("pk")
    for field in fields:
        permissions = dict(field.permissions_json or {})
        for action in ("view", "edit"):
            pending_key = f"{action}_invitation_ids"
            pending = permissions.get(pending_key, [])
            if invitation.pk not in pending:
                continue
            permissions[pending_key] = [item for item in pending if item != invitation.pk]
            member_key = f"{action}_member_ids"
            if permissions.get(member_key) is not None:
                permissions[member_key] = sorted(set(permissions[member_key]) | {member.pk})
        if permissions != field.permissions_json:
            field.permissions_json = permissions
            field.save(update_fields=["permissions_json", "updated_at"])


def required_custom_fields_missing(*, business, entity_type, entity_id, required):
    references = [str(item).strip() for item in required or [] if str(item).strip()]
    if not references:
        return []

    definitions = list(CustomFieldDefinition.objects.filter(
        business=business,
        entity_type=entity_type,
    ).filter(_definition_reference_query(references)))
    active_definitions = [definition for definition in definitions if definition.is_active]
    values_by_definition = {
        value.definition_id: value
        for value in CustomFieldValue.objects.filter(
            business=business,
            entity_type=entity_type,
            entity_id=str(entity_id),
            definition__in=active_definitions,
        )
    }
    definitions_by_ref = {definition.key: definition for definition in definitions}
    definitions_by_ref.update({str(definition.id): definition for definition in definitions})

    missing = []
    for reference in references:
        definition = definitions_by_ref.get(reference)
        if definition is None:
            missing.append(reference)
            continue
        if not definition.is_active:
            continue
        value = values_by_definition.get(definition.id)
        if value is None or custom_field_value_is_empty(value.value_json):
            missing.append(definition.key)
    return missing


def custom_field_value_is_empty(value_json):
    if value_json in (None, "", [], {}):
        return True
    if not isinstance(value_json, dict):
        return False
    if "value" not in value_json:
        return False
    return value_json.get("value") in (None, "", [], {})


def validate_custom_field_value(*, definition, value_json):
    value_json = value_json or {}
    if not isinstance(value_json, dict):
        raise ValidationError({"value_json": "Custom field value must be an object."})
    if "value" not in value_json:
        if value_json:
            raise ValidationError({"value_json": "Custom field value must include a 'value' key."})
        return {}

    raw_value = value_json.get("value")
    if raw_value in (None, "", [], {}):
        return {**value_json, "value": raw_value}

    normalized = _normalize_value(definition, raw_value)
    return {**value_json, "value": normalized}


def _definition_reference_query(references):
    from django.db.models import Q

    query = Q(key__in=references)
    numeric_ids = [int(reference) for reference in references if reference.isdigit()]
    if numeric_ids:
        query |= Q(id__in=numeric_ids)
    return query


def _normalize_value(definition, value):
    field_type = definition.field_type
    if field_type in {
        CustomFieldDefinition.FieldTypes.TEXT,
        CustomFieldDefinition.FieldTypes.TEXTAREA,
        CustomFieldDefinition.FieldTypes.PHONE,
    }:
        if not isinstance(value, str):
            raise ValidationError({"value_json": "Value must be a string."})
        if field_type == CustomFieldDefinition.FieldTypes.PHONE and not any(character.isdecimal() for character in value):
            raise ValidationError({"value_json": "Phone value must contain a digit."})
        return value
    if field_type in {CustomFieldDefinition.FieldTypes.NUMBER, CustomFieldDefinition.FieldTypes.MONEY}:
        return _normalize_decimal(value)
    if field_type in {CustomFieldDefinition.FieldTypes.DATE, CustomFieldDefinition.FieldTypes.DATETIME}:
        parser = parse_date if field_type == CustomFieldDefinition.FieldTypes.DATE else parse_datetime
        try:
            valid = isinstance(value, str) and parser(value) is not None
        except ValueError:
            valid = False
        if not valid:
            raise ValidationError({"value_json": f"Value must be an ISO {field_type} string."})
        return value
    if field_type == CustomFieldDefinition.FieldTypes.SELECT:
        if not isinstance(value, str):
            raise ValidationError({"value_json": "Value must be a string option."})
        if value not in _allowed_options(definition):
            raise ValidationError({"value_json": "Value is not in the allowed options."})
        return value
    if field_type == CustomFieldDefinition.FieldTypes.MULTISELECT:
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            raise ValidationError({"value_json": "Value must be a list of string options."})
        allowed = _allowed_options(definition)
        if any(item not in allowed for item in value):
            raise ValidationError({"value_json": "One or more values are not in the allowed options."})
        return value
    if field_type == CustomFieldDefinition.FieldTypes.BOOLEAN:
        if not isinstance(value, bool):
            raise ValidationError({"value_json": "Value must be a boolean."})
        return value
    if field_type == CustomFieldDefinition.FieldTypes.EMAIL:
        if not isinstance(value, str):
            raise ValidationError({"value_json": "Value must be an email string."})
        try:
            validate_email(value)
        except Exception as exc:
            raise ValidationError({"value_json": "Value must be a valid email."}) from exc
        return value
    if field_type == CustomFieldDefinition.FieldTypes.URL:
        if not isinstance(value, str):
            raise ValidationError({"value_json": "Value must be a URL string."})
        try:
            URLValidator()(value)
        except Exception as exc:
            raise ValidationError({"value_json": "Value must be a valid URL."}) from exc
        return value
    return value


def _normalize_decimal(value):
    if isinstance(value, bool):
        raise ValidationError({"value_json": "Value must be numeric."})
    try:
        decimal = Decimal(str(value).replace(" ", "").replace(",", "."))
    except (InvalidOperation, ValueError):
        raise ValidationError({"value_json": "Value must be numeric."})
    if not decimal.is_finite():
        raise ValidationError({"value_json": "Value must be numeric."})
    return str(decimal)


def _allowed_options(definition):
    options = (definition.options_json or {}).get("options") or []
    allowed = []
    for option in options:
        if isinstance(option, dict):
            option_value = option.get("value", option.get("key", option.get("label")))
        else:
            option_value = option
        if option_value not in (None, ""):
            allowed.append(str(option_value))
    return set(allowed)
