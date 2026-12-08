"""Candidate catalog mappings for Kazakhstan Accounting 3.0, pending live proof."""
from .read_core import EntityMapping


CATALOG_FIELDS = (("id", "Ref_Key"), ("name", "Description"))

PILOT_MAPPINGS = (
    EntityMapping("organizations", "Catalog_Организации", CATALOG_FIELDS),
    EntityMapping("products", "Catalog_Номенклатура", CATALOG_FIELDS),
    EntityMapping("counterparties", "Catalog_Контрагенты", CATALOG_FIELDS),
)
