"""Apply the explicit assumptions of a tax control example."""
from decimal import Decimal, ROUND_HALF_UP


CENT = Decimal("0.01")
ZERO = Decimal("0.00")


def money(value):
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def difference(first, second):
    return None if first is None or second is None else first - second


def tax_example(
    *, price, price_mode, vat_rate=None, deductible_vat=None, direct_cost=None,
    operating_cost=None, income_tax=None,
):
    if price_mode == "not_applicable":
        base, vat, total = price, ZERO, price
        vat_difference = ZERO
    elif price_mode == "excluded":
        base = price
        vat = None if vat_rate is None else money(price * vat_rate / 100)
        total = None if vat is None else base + vat
        vat_difference = difference(vat, deductible_vat)
    else:
        total = price
        base = None if vat_rate is None else money(price / (1 + vat_rate / 100))
        vat = difference(total, base)
        vat_difference = difference(vat, deductible_vat)

    margin = difference(base, direct_cost)
    profit = difference(margin, operating_cost)
    return {
        "revenue_without_vat": base,
        "output_vat": vat,
        "price_with_vat": total,
        "vat_difference": vat_difference,
        "margin": margin,
        "margin_percent": None if margin is None or not base else money(margin / base * 100),
        "operating_result": profit,
        "income_tax": income_tax,
        "net_result": difference(profit, income_tax),
    }
