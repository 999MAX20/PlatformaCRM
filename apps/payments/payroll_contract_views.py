from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.audit import write_actor_audit_log
from apps.core.file_scanning import open_clean_attachment
from apps.core.models import AuditLog

from .payroll_contract_models import PayrollContractDraft
from .payroll_contract_review import review_contract_basis
from .payroll_contracts import (
    ContractStorageUnavailable, contracts_available, draft_data, payroll_contract_selection, upload_contract,
)
from .payroll_terms import employee_terms_member, payroll_terms_business
from .payroll_terms_views import PayrollFixedTermsScope


NO_STORE = {"Cache-Control": "private, no-store"}


class ContractList(PayrollFixedTermsScope):
    before = serializers.IntegerField(min_value=1, max_value=2147483647, required=False)


class ContractUpload(PayrollFixedTermsScope):
    file = serializers.FileField()
    kind = serializers.ChoiceField(PayrollContractDraft.Kinds.values)
    number = serializers.CharField(max_length=120, allow_blank=True, default="")
    signed_on = serializers.DateField(allow_null=True, required=False)
    ends_on = serializers.DateField(allow_null=True, required=False)

    def validate(self, data):
        if data.get("signed_on") and data.get("ends_on") and data["ends_on"] < data["signed_on"]:
            raise ValidationError({"ends_on": "Choose an end date on or after the document date."})
        return data


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser, FormParser])
@permission_classes([IsAuthenticated])
def payroll_contracts_view(request):
    reading = request.method == "GET"
    form = (ContractList if reading else ContractUpload)(data=request.query_params if reading else request.data)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = payroll_terms_business(request.user, data.pop("business"))
    member = employee_terms_member(business, data.pop("member"))
    ready = contracts_available()
    if reading:
        response = {"member": member.pk, "can_upload": ready and member.is_active, "items": [], "next": None,
                    "state": "ready" if ready else "setup_required"}
        if ready:
            rows = payroll_contract_selection(business, member)
            if data.get("before") is not None:
                rows = rows.filter(revision__lt=data["before"])
            page = list(rows[:51])
            response.update(items=[draft_data(item) for item in page[:50]], next=page[49].revision if len(page) > 50 else None)
        return Response(response, headers=NO_STORE)
    if not ready:
        raise ContractStorageUnavailable()
    key = request.headers.get("Idempotency-Key")
    if not key:
        raise ValidationError({"idempotency_key": "This header is required."})
    draft, code = upload_contract(request.user, business, member_number=member.pk, file=data.pop("file"), key=key, terms=data)
    return Response(draft_data(draft), status=code, headers=NO_STORE)


def _private_contract(request, contract_id):
    form = PayrollFixedTermsScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    business = payroll_terms_business(request.user, form.validated_data["business"])
    member = employee_terms_member(business, form.validated_data["member"])
    if not contracts_available():
        raise ContractStorageUnavailable()
    draft = get_object_or_404(payroll_contract_selection(business, member), pk=contract_id)
    return business, member, draft


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def payroll_contract_download(request, contract_id):
    business, member, draft = _private_contract(request, contract_id)
    blob = draft.attachment
    source = open_clean_attachment(blob)
    try:
        write_actor_audit_log(actor=request.user, business=business, instance=draft, action=AuditLog.Actions.DOWNLOAD,
            metadata={"kind": "payroll_contract_draft", "member": member.pk, "revision": draft.revision})
    except Exception:
        source.close()
        raise
    return FileResponse(source, as_attachment=True, filename=draft.filename, content_type=blob.content_type,
                        headers=NO_STORE | {"X-Content-Type-Options": "nosniff"})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def payroll_contract_review(request, contract_id):
    business, member, draft = _private_contract(request, contract_id)
    result = review_contract_basis(draft)
    write_actor_audit_log(actor=request.user, business=business, instance=draft, action=AuditLog.Actions.DOWNLOAD,
        metadata={"kind": "payroll_contract_basis_review", "member": member.pk, "revision": draft.revision})
    return Response(result, headers=NO_STORE)
