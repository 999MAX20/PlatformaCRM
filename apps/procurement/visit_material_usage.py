"""Physical usage from already scoped, signed visit movement parts (M07)."""

from collections import defaultdict
from decimal import Decimal


def _actual_quantity(parts):
    # A return can precede its issue in the report. Reconcile each original
    # allocation separately so another issue cannot cover a missing source.
    balances = defaultdict(Decimal)
    for part in parts:
        quantity = part["quantity"]
        if quantity is None or not quantity.is_finite():
            return None
        if part["kind"] == "consumption":
            if quantity <= 0:
                return None
            source = part["movement"]
        else:
            source = part["source_movement"]
            if quantity >= 0 or source is None or part["receipt"] is None:
                return None
        balances[source, part["receipt"]] += quantity
    if any(balance < 0 for balance in balances.values()):
        return None
    return sum(balances.values(), Decimal(0))


def visit_material_usage(rows):
    """Group material_visit_costs rows for complete visits of one authorized business.

    Quantities are signed per allocation, not the stock balance after posting.
    Missing or conflicting evidence leaves actual usage unknown. A preparation
    kit never supplies the clinical norm. No prices or patient data are copied.
    """
    groups = defaultdict(dict)
    conflicts = set()
    for row in rows:
        if row.get("visit") is None:
            continue
        for part in row.get("parts", ()):
            if part.get("kind") not in ("consumption", "return"):
                continue
            key = (row["visit"], row["branch"], part["material_id"], part["unit"])
            # StockLotAllocation is unique per movement/receipt, including
            # a single untracked remainder. Lot labels are not identifiers.
            identity = (part["movement"], part["receipt"])
            source = {
                "movement": part["movement"], "receipt": part["receipt"],
                "kind": part["kind"], "source_movement": part.get("source_movement"),
                "quantity": Decimal(part["quantity"]) if part["quantity"] is not None else None,
            }
            if groups[key].setdefault(identity, source) != source:
                conflicts.add(key)

    result = []
    for key, allocations in groups.items():
        visit, branch, material_id, unit = key
        parts = list(allocations.values())
        result.append({
            "visit": visit, "branch": branch, "material_id": material_id, "unit": unit,
            "actual_quantity": None if key in conflicts else _actual_quantity(parts),
            "norm_quantity": None, "deviation_quantity": None, "parts": parts,
        })
    return result
