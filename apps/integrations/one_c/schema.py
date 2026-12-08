"""Discover exposed entity sets and field signatures from a 1C OData publication."""
from hashlib import sha256
import json
from xml.etree import ElementTree

from .base import OneCReadError


def tag(element):
    return element.tag.rsplit("}", 1)[-1]


def parse_metadata(data):
    try:
        text = data.decode("utf-8-sig")
        if "<!DOCTYPE" in text.upper() or "<!ENTITY" in text.upper() or "\x00" in text:
            raise ValueError
        root = ElementTree.fromstring(text)
        if tag(root) != "Edmx":
            raise ValueError
    except (ValueError, ElementTree.ParseError):
        raise OneCReadError("invalid_metadata") from None

    types = {}
    collections = {}
    for schema in (node for node in root.iter() if tag(node) == "Schema"):
        namespace = schema.get("Namespace", "")
        alias = schema.get("Alias")
        for entity in schema:
            if tag(entity) == "EntityType" and entity.get("Name"):
                fields = {field.get("Name"): field.get("Type") for field in entity
                          if tag(field) == "Property" and field.get("Name") and field.get("Type")}
                types[f"{namespace}.{entity.get('Name')}"] = fields
                if alias:
                    types[f"{alias}.{entity.get('Name')}"] = fields
            if tag(entity) == "EntityContainer":
                for item in entity:
                    if tag(item) == "EntitySet" and item.get("Name") and item.get("EntityType"):
                        name, entity_type = item.get("Name"), item.get("EntityType")
                        if name in collections and collections[name] != entity_type:
                            raise OneCReadError("ambiguous_metadata")
                        collections[name] = entity_type
    if not collections:
        raise OneCReadError("empty_metadata")
    return {name: types[kind] for name, kind in collections.items() if kind in types}


def schema_fingerprint(schema):
    return sha256(json.dumps(schema, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
