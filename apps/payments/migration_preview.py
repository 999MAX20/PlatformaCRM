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
CONTROL_FIELDS = ("branch_id", "account_key", "rows", "received", "refunded")
MAX_BYTES = 512 * 1024
MAX_ROWS = 2000
REFERENCE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}")
MONEY = re.compile(r"[0-9]{1,12}(?:\.[0-9]{1,2})?")
CONTROL_MONEY = re.compile(r"[0-9]{1,16}(?:\.[0-9]{1,2})?")
CONTROL_COUNT = re.compile(r"[0-9]{1,9}")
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


def _csv_input(text, fields, field):
    try:
        content = text.encode("utf-8")
    except UnicodeEncodeError:
        raise ValidationError({field: "Use a valid UTF-8 CSV file."}) from None
    if len(content) > MAX_BYTES:
        raise ValidationError({field: "The normalized CSV exceeds 512 KiB."})
    try:
        reader = csv.reader(StringIO(text.removeprefix("\ufeff"), newline=""), strict=True)
        if tuple(column.strip() for column in next(reader, ())) != fields:
            raise ValidationError({field: "The CSV header does not match the finance template."})
        for columns in reader:
            if columns and any(column.strip() for column in columns):
                yield reader.line_num, columns
    except csv.Error:
        raise ValidationError({field: "Use a UTF-8 CSV file with comma separators and valid quotations."}) from None


def preview_history(text, *, branch_ids, today, controls_csv=None):
    report = _check_rows(_csv_input(text, FIELDS, "csv"), branch_ids, today)
    report.update(fingerprint=sha256(text.encode("utf-8")).hexdigest(), currency="KZT")
    if controls_csv is not None:
        expected = _expected_controls(controls_csv, branch_ids)
        report["comparison"] = _compare_controls(report["controls"], expected)
        report["control_fingerprint"] = sha256(controls_csv.encode("utf-8")).hexdigest()
    return report


def _expected_controls(text, branch_ids):
    expected = {}
    for number, columns in _csv_input(text, CONTROL_FIELDS, "controls_csv"):
        if len(expected) >= MAX_ROWS:
            raise ValidationError({"controls_csv": "Use at most 2000 nonblank rows per file."})
        if len(columns) != len(CONTROL_FIELDS):
            raise ValidationError({"controls_csv": f"Control row {number} has the wrong number of columns."})
        branch, account, count, received, refunded = (column.strip() for column in columns)
        if (
            not BRANCH.fullmatch(branch) or int(branch) not in branch_ids or not REFERENCE.fullmatch(account)
            or not CONTROL_COUNT.fullmatch(count)
            or not all(CONTROL_MONEY.fullmatch(amount) for amount in (received, refunded))
        ):
            raise ValidationError({"controls_csv": f"Control row {number} has invalid or unavailable values."})
        key = (int(branch), account)
        if key in expected:
            raise ValidationError({"controls_csv": f"Control row {number} repeats a branch and account."})
        expected[key] = {"rows": int(count), "received": format(Decimal(received), ".2f"),
                         "refunded": format(Decimal(refunded), ".2f")}
    return expected


def _compare_controls(calculated, expected):
    observed = {
        (row["branch"], row["account_key"]): {field: row[field] for field in ("rows", "received", "refunded", "net")}
        for row in calculated
    }
    groups = []
    for branch, account in sorted(observed.keys() | expected.keys()):
        actual = observed.get((branch, account))
        target = expected.get((branch, account))
        if actual is None:
            state = "missing_calculated"
        elif target is None:
            state = "missing_expected"
        else:
            state = "matched" if all(actual[field] == value for field, value in target.items()) else "different"
        groups.append({"branch": branch, "account_key": account, "state": state, "calculated": actual, "expected": target})
    return groups


def _check_rows(reader, branch_ids, today):
    candidates = defaultdict(list)
    issues = []
    total_rows = 0
    for line_number, columns in reader:
        total_rows += 1
        if total_rows > MAX_ROWS:
            raise ValidationError({"csv": "Use at most 2000 nonblank rows per file."})
        row, issue = _parse_row(columns, branch_ids, today)
        if issue:
            issues.append({"row": line_number, "code": issue})
        else:
            candidates[row.source_id].append((line_number, row))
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
