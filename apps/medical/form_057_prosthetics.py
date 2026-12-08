from collections import Counter, defaultdict

from django.utils import timezone
from rest_framework.exceptions import ValidationError


CONTENT_KEY = "form_057_prosthetics"
PLACEMENT_KEY = "prosthetic_placement"
RESIDENCES = ("local", "out_of_town", "unknown")
KINDS = ("metal", "stamped", "cast", "plastic", "veneer", "ceramic", "other_crown")
IMPLANT_CROWN = "implant_crown"
BRIDGE = "bridge"
POST_TOOTH = "post_tooth"
REMOVABLE = "removable"
REMOVABLE_GRAPHS = {"partial_plate": 21, "full_plastic": 22, "partial_attachment": 23,
                    "partial_clasp": 24, "full_plate": 25}
FUNDING = ("paid", "free", "unknown")
CROWN_MATERIALS = ("metal_ceramic", "zirconia", "all_ceramic", "other", "unknown")
BRIDGE_MATERIALS = ("cast_metal", *CROWN_MATERIALS)
GRAPH_LABELS = {
    1: "Дата",
    2: "Посещения",
    3: "Иногородние",
    4: "Одиночные коронки",
    5: "Металлические",
    6: "Штампованные",
    7: "Литые",
    8: "Пластмассовые коронки и зубы",
    9: "Виниры",
    10: "Керамические",
}
TYPED_GRAPHS = {"stamped": 6, "cast": 7, "plastic": 8, "veneer": 9, "ceramic": 10}
IMPLANT_BRIDGE_LABELS = {
    11: "Одиночные коронки на имплантатах",
    12: "Металлокерамические коронки на имплантатах",
    13: "Циркониевые коронки на имплантатах",
    14: "Цельнокерамические коронки на имплантатах",
    15: "Мостовидные протезы",
    16: "Литые зубы",
    17: "Литые зубы",
    18: "Металлокерамические единицы в мостах",
    19: "Цельнокерамические единицы в мостах",
}
IMPLANT_BRIDGE_REVIEW = ("Для граф 16 и 17 в бланке повторяется подпись «литые зубы». "
                         "Распределение единиц по этим графам уточняет клиника.")
DELIVERY_LABELS = {
    20: "Штифтовые зубы",
    21: "Частичные пластиночные протезы",
    22: "Полные пластмассовые протезы",
    23: "Частичные бюгельные на аттачментах",
    24: "Частичные бюгельные на кламмерах",
    25: "Полные съёмные пластиночные протезы",
    26: "Получили протез",
    27: "Получили протез бесплатно",
}
DELIVERY_REVIEW = ("Графа 25 показывает явно подтверждённые полные пластиночные протезы. "
                   "Правило включения полных пластмассовых из графы 22 уточняет клиника. "
                   "Охват других конструкций в графах 26–27 сверяется по заполненному бланку.")


def validate_prosthetics(value):
    if not isinstance(value, dict) or value.keys() != {"residence"} or value["residence"] not in RESIDENCES:
        raise ValidationError({"content": "Provide the confirmed patient locality or mark it unknown."})
    return dict(value)


def validate_placement(item, *, prosthetic_visit, placed_teeth, post_teeth):
    placement = item[PLACEMENT_KEY]
    if (not prosthetic_visit or not isinstance(placement, dict)
            or item.keys() & {"filling_indication", "surgery", "orthodontic_installation"}):
        raise ValidationError({"content": "Select a single placement classification on a prosthetic visit."})
    kind = placement.get("kind")
    keys = placement.keys() - {"receipt"}
    if "receipt" in placement:
        if kind == "veneer":
            raise ValidationError({"content": "Select a supported prosthesis for delivery reporting."})
        _validate_receipt(placement["receipt"])
    if kind == REMOVABLE:
        if (keys != {"kind", "appliance"} or not isinstance(placement["appliance"], str)
                or placement["appliance"] not in REMOVABLE_GRAPHS or "receipt" not in placement):
            raise ValidationError({"content": "Select the type and delivery status of the issued removable prosthesis."})
        return
    if not item["teeth"]:
        raise ValidationError({"content": "Select FDI teeth for the prosthetic placement."})
    if kind == BRIDGE:
        if keys != {"kind", "units"}:
            raise ValidationError({"content": "Provide supported bridge placement fields."})
        _validate_bridge(placement.get("units"), item["teeth"])
    elif kind == IMPLANT_CROWN:
        if keys != {"kind", "material"} or placement["material"] not in CROWN_MATERIALS:
            raise ValidationError({"content": "Provide a supported material for single crowns on implants."})
    elif kind not in (*KINDS, POST_TOOTH) or keys != {"kind"}:
        raise ValidationError({"content": "Select a supported prosthetic placement type."})
    used_positions = post_teeth if kind == POST_TOOTH else placed_teeth
    if used_positions.intersection(item["teeth"]):
        raise ValidationError({"content": "Record each FDI position once for prosthetic placements in this visit."})
    used_positions.update(item["teeth"])


def _validate_receipt(receipt):
    invalid = ValidationError({"content": "Confirm delivery funding and give the basis for free delivery."})
    if (not isinstance(receipt, dict) or receipt.get("funding") not in FUNDING
            or receipt.keys() - {"funding", "basis"}):
        raise invalid
    if receipt["funding"] == "free":
        basis = receipt.get("basis")
        if not isinstance(basis, str) or not basis.strip() or len(basis) > 500:
            raise invalid
    elif "basis" in receipt:
        raise invalid


def _validate_bridge(units, teeth):
    invalid = ValidationError({"content": "Record one material per FDI position for a bridge of at least two units."})
    if not isinstance(units, list) or len(units) != len(teeth) or len(units) < 2:
        raise invalid
    positions = set()
    for unit in units:
        if (not isinstance(unit, dict) or unit.keys() != {"tooth", "material"}
                or type(unit["tooth"]) is not int or unit["material"] not in BRIDGE_MATERIALS):
            raise invalid
        positions.add(unit["tooth"])
    if positions != set(teeth):
        raise invalid


class ProstheticStatistics:
    def __init__(self, business_tz):
        self.business_tz = business_tz
        self.days = {}
        self.receipts = defaultdict(lambda: defaultdict(set))
        self.versions = []

    def collect(self, versions):
        for version, content in versions:
            profile = content.get(CONTENT_KEY)
            if profile:
                self._count(version, content, profile["residence"])
                self.versions.append(version.pk)
            yield version, content

    def _count(self, version, content, residence):
        day = timezone.localtime(version.encounter.started_at, self.business_tz).date()
        row = self.days.setdefault(day, Counter())
        row["visits"] += 1
        row["out_of_town"] += residence == "out_of_town"
        row["unknown_residence"] += residence == "unknown"
        for item in content.get("procedure_items", ()):
            if placement := item.get(PLACEMENT_KEY):
                kind = placement["kind"]
                if kind == IMPLANT_CROWN:
                    quantity = len(item["teeth"])
                    row["implant_crowns"] += quantity
                    row[f"implant_{placement['material']}"] += quantity
                elif kind == BRIDGE:
                    row["bridges"] += 1
                    row["bridge_units"] += len(placement["units"])
                    row.update(f"bridge_{unit['material']}" for unit in placement["units"])
                elif kind == REMOVABLE:
                    row[placement["appliance"]] += 1
                else:
                    row[kind] += len(item["teeth"])
                if receipt := placement.get("receipt"):
                    recipients = self.receipts[day]
                    recipients["all"].add(version.encounter.patient_id)
                    if receipt["funding"] != "paid":
                        recipients[receipt["funding"]].add(version.encounter.patient_id)

    @staticmethod
    def _present(row):
        graphs = {
            2: row["visits"],
            3: row["out_of_town"],
            4: sum(row[kind] for kind in KINDS if kind != "veneer"),
            5: None,
            **{graph: row[kind] for kind, graph in TYPED_GRAPHS.items()},
        }
        return {
            "counts": [{"graph": graph, "total": count} for graph, count in graphs.items()],
            "unknown_residence": row["unknown_residence"],
            "metal_without_subtype": row["metal"],
        }

    @staticmethod
    def _implant_bridge(row):
        counts = {
            11: row["implant_crowns"], 12: row["implant_metal_ceramic"], 13: row["implant_zirconia"],
            14: row["implant_all_ceramic"], 15: row["bridges"], 16: None, 17: None,
            18: row["bridge_metal_ceramic"], 19: row["bridge_all_ceramic"],
        }
        return {
            "counts": [{"graph": graph, "total": total} for graph, total in counts.items()],
            "bridge_units": row["bridge_units"],
            "unknown_implant_material": row["implant_unknown"],
            "unknown_bridge_material": row["bridge_unknown"],
        }

    @staticmethod
    def _delivery(row, recipients):
        free = recipients.get("free", set())
        counts = {
            20: row[POST_TOOTH],
            **{graph: row[appliance] for appliance, graph in REMOVABLE_GRAPHS.items()},
            26: len(recipients.get("all", ())),
            27: len(free),
        }
        return {
            "counts": [{"graph": graph, "total": total} for graph, total in counts.items()],
            "unknown_funding_recipients": len(recipients.get("unknown", set()) - free),
        }

    def report(self):
        if not self.days:
            return None
        totals = Counter()
        for row in self.days.values():
            totals.update(row)
        days = sorted(self.days.items())
        result = {
            "days": [{"date": day, **self._present(row)} for day, row in days],
            "totals": self._present(totals),
        }
        if totals["implant_crowns"] or totals["bridges"]:
            result["implant_bridge"] = {
                "days": [{"date": day, **self._implant_bridge(row)} for day, row in days],
                "totals": self._implant_bridge(totals),
            }
        if totals[POST_TOOTH] or self.receipts:
            recipients = {key: set().union(*(day.get(key, ()) for day in self.receipts.values()))
                          for key in ("all", "free", "unknown")}
            result["delivery"] = {
                "days": [{"date": day, **self._delivery(row, self.receipts.get(day, {}))} for day, row in days],
                "totals": self._delivery(totals, recipients),
            }
        return result
