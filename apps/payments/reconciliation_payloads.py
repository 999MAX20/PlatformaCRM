from decimal import Decimal

from rest_framework import serializers
from rest_framework.exceptions import ValidationError

from apps.core.file_validation import normalize_extension
from apps.core.import_workspace.uploads import parse_upload
from .reconciliation_models import ReconciliationInput


STATEMENT_COLUMNS = {"reference", "source_date", "kind", "amount", "currency"}
STATEMENT_MAX_BYTES = 256 * 1024
STATEMENT_MAX_ROWS = 50


class ReconciliationLineSerializer(serializers.Serializer):
    reference = serializers.RegexField(r"\A[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}\Z")
    source_date = serializers.DateField()
    kind = serializers.ChoiceField(ReconciliationInput.Kinds.values)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))


class ReconciliationInputSerializer(ReconciliationLineSerializer):
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class ReconciliationStatementSerializer(serializers.Serializer):
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    statement = serializers.FileField(allow_empty_file=False, max_length=150)


def read_reconciliation_statement(upload):
    if normalize_extension(upload.name) != "csv" or upload.size > STATEMENT_MAX_BYTES:
        raise ValidationError({"statement": "Use a UTF-8 CSV file up to 256 KB."})
    (_, rows), = parse_upload(upload)
    if len(rows) > STATEMENT_MAX_ROWS or set(rows[0]) != STATEMENT_COLUMNS:
        raise ValidationError({"statement": "Use up to 50 rows and the columns reference, source_date, kind, amount, currency."})
    normalized = []
    references = set()
    for number, row in enumerate(rows, start=1):
        form = ReconciliationLineSerializer(data=row)
        if not form.is_valid() or row["currency"] != "KZT":
            raise ValidationError({"statement": f"Review the normalized data row {number}. It must be in KZT."})
        values = form.validated_data
        if values["reference"] in references:
            raise ValidationError({"statement": f"A reference is repeated at normalized data row {number}."})
        references.add(values["reference"])
        normalized.append(values)
    return normalized
