"""Check normalized cash history without inserting ledger rows."""
import csv
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from hashlib import sha256
from io import StringIO

from rest_framework.exceptions import ValidationError


FIELDS = ("source_id", "kind", "source_date", "currency", "branch_id", "account_key", "amount")
MAX_BYTES = 512 * 1024
MAX_ROWS = 2000
REFERENCE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}")
MONEY = re.compile(r"[0-9]{1,12}(?:\.[0-9]{1,2})?")
BRANCH = re.compile(r"[1-9][0-9]{0,18}")
ISO_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
ZERO = Decimal("0.00")


@dataclass(frozen=True)
class CashHistoryRow:
    source_id: str
    kind: str
    source_date: date
    branch: int
    account_key: str
    amount: Decimal


def _parse_row(columns, branch_ids, today):
    if len(columns) != len(FIELDS):
        return None, "column_count"
    source_id, kind, day, currency, branch, account_key, amount = (column.strip() for column in columns)
    if not REFERENCE.fullmatch(source_id):
        return None, "source_id"
    if kind not in ("receipt", "refund"):
        return None, "unsupported_kind"
    if not ISO_DAY.fullmatch(day):
        return None, "date"
    try:
        source_date = date.fromisoformat(day)
    except ValueError:
        return None, "date"
    if not 2 <= source_date.year <= 9998 or source_date > today:
        return None, "date"
    if currency != "KZT":
        return None, "currency"
    if not BRANCH.fullmatch(branch) or int(branch) not in branch_ids:
        return None, "branch"
    if not REFERENCE.fullmatch(account_key):
        return None, "account"
    if not MONEY.fullmatch(amount) or Decimal(amount) <= ZERO:
        return None, "amount"
    return CashHistoryRow(source_id, kind, source_date, int(branch), account_key, Decimal(amount)), None


def _totals():
    return {"receipt": ZERO, "refund": ZERO, "count": 0}


def preview_history(text, *, branch_ids, today):
    try:
        content = text.encode("utf-8")
    except UnicodeEncodeError:
        raise ValidationError({"csv": "Use a valid UTF-8 CSV file."}) from None
    if len(content) > MAX_BYTES:
        raise ValidationError({"csv": "The normalized CSV exceeds 512 KiB."})
    try:
        reader = csv.reader(StringIO(text.removeprefix("\ufeff"), newline=""), strict=True)
        if tuple(column.strip() for column in next(reader, ())) != FIELDS:
            raise ValidationError({"csv": "The CSV header does not match the normalized finance template."})
        return _check_rows(reader, branch_ids, today) | {"fingerprint": sha256(content).hexdigest(), "currency": "KZT"}
    except csv.Error:
        raise ValidationError({"csv": "Use a UTF-8 CSV file with comma separators and valid quotations."}) from None


def _check_rows(reader, branch_ids, today):
    candidates = defaultdict(list)
    issues = []
    total_rows = 0
    for columns in reader:
        if not columns or all(not field.strip() for field in columns):
            continue
        total_rows += 1
        if total_rows > MAX_ROWS:
            raise ValidationError({"csv": "Use at most 2000 nonblank rows per file."})
        row, issue = _parse_row(columns, branch_ids, today)
        if issue:
            issues.append({"row": reader.line_num, "code": issue})
        else:
            candidates[row.source_id].append((reader.line_num, row))
    groups = defaultdict(_totals)
    good = 0
    for matches in candidates.values():
        _, first = matches[0]
        if any(row != first for _, row in matches[1:]):
            issues.extend({"row": number, "code": "conflicting_id"} for number, _ in matches)
            continue
        issues.extend({"row": number, "code": "repeated_id"} for number, _ in matches[1:])
        group = groups[(first.branch, first.account_key)]
        group[first.kind] += first.amount
        group["count"] += 1
        good += 1
    issue_counts = defaultdict(int)
    for issue in issues:
        issue_counts[issue["code"]] += 1
    return {
        "state": "empty" if total_rows == 0 else "review_required" if issues else "checked",
        "rows": total_rows, "valid_rows": good, "issue_counts": dict(issue_counts),
        "issues": sorted(issues, key=lambda item: item["row"]),
        "controls": [
            {"branch": branch, "account_key": account, "rows": sums["count"],
             "received": format(sums["receipt"], ".2f"), "refunded": format(sums["refund"], ".2f"),
             "net": format(sums["receipt"] - sums["refund"], ".2f")}
            for (branch, account), sums in sorted(groups.items())
        ],
    }
