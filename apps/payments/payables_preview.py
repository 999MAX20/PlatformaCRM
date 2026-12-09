"""Calculate supplier exposure from explicitly supplied quantities and amounts."""

from decimal import Decimal, ROUND_DOWN


def supplier_exposure(
    *, ordered_quantity, received_quantity=None, requested_quantity=None,
    contract_amount=None, accepted_amount=None, paid_amount=None, applied_amount=None,
):
    pending_quantity = None if received_quantity is None else ordered_quantity - received_quantity
    return {
        "ordered_quantity": ordered_quantity,
        "received_quantity": received_quantity,
        "pending_quantity": pending_quantity,
        "requested_quantity": requested_quantity,
        "unrequested_quantity": None if pending_quantity is None or requested_quantity is None
        else pending_quantity - requested_quantity,
        "fulfilled_percent": None if received_quantity is None else
        (received_quantity * 100 / ordered_quantity).quantize(Decimal("0.01"), rounding=ROUND_DOWN),
        "contract_amount": contract_amount,
        "accepted_amount": accepted_amount,
        "paid_amount": paid_amount,
        "applied_amount": applied_amount,
        "unapplied_advance": None if paid_amount is None or applied_amount is None else paid_amount - applied_amount,
        "payable_amount": None if accepted_amount is None or applied_amount is None else accepted_amount - applied_amount,
    }
