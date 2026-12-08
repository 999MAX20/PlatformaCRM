"""Transport-independent 1C read contract, capabilities and organization checks."""
from dataclasses import dataclass
from hashlib import sha256
from typing import Protocol
from uuid import UUID

from .base import OneCReadError
from .schema import parse_metadata, schema_fingerprint


class ReadTransport(Protocol):
    def metadata(self) -> bytes: ...

    def sample(self, entity, *, fields, limit, scope_filter) -> list[dict]: ...


COMMON_FIELDS = {"id": "Edm.Guid", "name": "Edm.String", "code": "Edm.String", "organization": "Edm.Guid"}
MAPPING_FIELDS = {
    "organizations": COMMON_FIELDS,
    "products": {**COMMON_FIELDS, "sku": "Edm.String"},
    "counterparties": COMMON_FIELDS,
    "documents": {**COMMON_FIELDS, "number": "Edm.String", "date": "Edm.DateTime"},
}


@dataclass(frozen=True)
class EntityMapping:
    kind: str
    entity: str
    fields: tuple[tuple[str, str], ...]

    def validate(self, schema):
        expected = MAPPING_FIELDS.get(self.kind, {})
        fields = dict(self.fields)
        entity_fields = schema.get(self.entity, {})
        if (not self.entity.isidentifier() or len(fields) != len(self.fields)
                or len(set(fields.values())) != len(fields) or "id" not in fields
                or (self.kind == "documents" and (not self.entity.startswith("Document_") or "organization" not in fields))
                or (self.kind != "documents" and (not self.entity.startswith("Catalog_") or "name" not in fields))
                or any(not source.isidentifier() or target not in expected or entity_fields.get(source) != expected[target]
                       for target, source in fields.items())):
            raise OneCReadError("mapping_schema_mismatch")
        return fields


@dataclass(frozen=True)
class ReadScope:
    business_id: int
    connector_id: int
    organization_ref: UUID

    def __post_init__(self):
        if self.business_id <= 0 or self.connector_id <= 0 or not isinstance(self.organization_ref, UUID) or not self.organization_ref.int:
            raise OneCReadError("organization_scope_required")


def discover(transport: ReadTransport, mappings):
    schema = parse_metadata(transport.metadata())
    capabilities = {}
    for mapping in mappings:
        try:
            fields = mapping.validate(schema)
        except OneCReadError:
            capabilities[mapping.kind] = "mapping_required"
        else:
            capabilities[mapping.kind] = ("scope_available" if mapping.kind == "organizations" or "organization" in fields
                                          else "organization_scope_required")
    return schema, schema_fingerprint(schema), capabilities


def scoped_sample(transport: ReadTransport, schema, mapping, scope: ReadScope, *, limit=3):
    fields = mapping.validate(schema)
    scope_field = fields.get("id" if mapping.kind == "organizations" else "organization")
    if not scope_field:
        raise OneCReadError("organization_scope_required")
    if not 1 <= limit <= 10:
        raise OneCReadError("invalid_query")
    rows = transport.sample(mapping.entity, fields=tuple(fields.values()), limit=limit,
                            scope_filter=(scope_field, scope.organization_ref))
    if len(rows) > limit:
        raise OneCReadError("unexpected_json")
    records = {}
    for row in rows:
        try:
            organization = UUID(str(row[scope_field]))
            reference = UUID(str(row[fields["id"]]))
        except (TypeError, ValueError, KeyError):
            raise OneCReadError("unverified_record_scope") from None
        if organization != scope.organization_ref or not reference.int:
            raise OneCReadError("unverified_record_scope")
        payload = {key: row.get(source) for key, source in fields.items() if key not in {"id", "organization"}}
        if any(value is not None and not isinstance(value, str) for value in payload.values()):
            raise OneCReadError("unexpected_json")
        identity = f"{scope.business_id}:{scope.connector_id}:{organization}:{mapping.kind}:{mapping.entity}:{reference}"
        key = sha256(identity.encode()).hexdigest()
        if key in records and records[key] != payload:
            raise OneCReadError("conflicting_duplicate")
        records[key] = payload
    return records
