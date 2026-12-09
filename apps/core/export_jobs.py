import logging
import re
import uuid

from django.conf import settings
from django.core.files.base import ContentFile
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.access import Actions, Resources, can
from apps.businesses.capabilities import resource_is_enabled
from apps.core.import_export import entity_export_queryset, export_entity_response
from apps.core.models import ExportJob
from apps.integrations.sanitization import sanitize_error_text


logger = logging.getLogger(__name__)
CASHFLOW_EXPORT_KEY = "cashflow"


def _csv_row_count(content):
    """Count csv.writer records without imposing a parser's field-size limit."""
    quoted = False
    rows = 0
    last_boundary = 0
    for token in re.finditer(rb'"|\r\n|\r|\n', content):
        if token.group() == b'"':
            quoted = not quoted
        elif not quoted:
            rows += 1
            last_boundary = token.end()
    if last_boundary < len(content):
        rows += 1
    return max(rows - 1, 0)


def export_resource(export_key):
    from apps.analytics.workspace_export import WORKSPACE_REPORTS

    if export_key in WORKSPACE_REPORTS:
        return Resources.ANALYTICS
    return {
        "clients": Resources.CLIENTS,
        "services": Resources.SETTINGS,
        "specialists": Resources.SETTINGS,
        "appointments": Resources.APPOINTMENTS,
        "leads": Resources.LEADS,
        "deals": Resources.DEALS,
        "sales": Resources.INTEGRATIONS,
        "catalog": Resources.INTEGRATIONS,
        "source_roi": Resources.ANALYTICS,
        "manager_performance": Resources.ANALYTICS,
        "funnel_velocity": Resources.ANALYTICS,
        "retention_ltv": Resources.ANALYTICS,
        CASHFLOW_EXPORT_KEY: Resources.ANALYTICS,
    }.get(export_key)


def request_entity_export(*, business, actor, export_key):
    resource = export_resource(export_key)
    if export_key == CASHFLOW_EXPORT_KEY or resource is None:
        raise ValidationError("Unsupported export entity.")
    if not resource_is_enabled(business, resource) or not can(actor, business, resource, Actions.VIEW).allowed:
        raise PermissionDenied("Export is not available.")
    row_count = entity_export_queryset(business, export_key, user=actor).count()
    if row_count > settings.EXPORT_MAX_ROWS:
        raise ValidationError({"export": f"Export cannot exceed {settings.EXPORT_MAX_ROWS} rows."})
    if row_count <= settings.EXPORT_SYNC_MAX_ROWS:
        return export_entity_response(business, export_key, user=actor), None
    job = _create_job(
        business=business,
        actor=actor,
        kind=ExportJob.Kinds.ENTITY,
        export_key=export_key,
        parameters={"expected_rows": row_count},
        row_count=row_count,
    )
    return None, job


def request_report_export(*, business, actor, report_key, start_date, end_date):
    if report_key == CASHFLOW_EXPORT_KEY or export_resource(report_key) != Resources.ANALYTICS:
        raise ValidationError("Unsupported analytics report.")
    if not resource_is_enabled(business, Resources.ANALYTICS) or not can(actor, business, Resources.ANALYTICS, Actions.VIEW).allowed:
        raise PermissionDenied("Export is not available.")
    days = (end_date - start_date).days + 1
    if days <= settings.REPORT_EXPORT_SYNC_MAX_DAYS:
        from apps.analytics.reports import export_report_csv

        return export_report_csv(
            business,
            report_key,
            user=actor,
            start_date=start_date,
            end_date=end_date,
        ), None
    job = _create_job(
        business=business,
        actor=actor,
        kind=ExportJob.Kinds.ANALYTICS_REPORT,
        export_key=report_key,
        parameters={"start": start_date.isoformat(), "end": end_date.isoformat()},
    )
    return None, job


def request_cashflow_export(*, business, actor, filters):
    from apps.analytics.manual_finance import can_view_manual_accruals

    if not can_view_manual_accruals(business, actor):
        raise PermissionDenied("Cash flow export is not available.")
    return _create_job(business=business, actor=actor, kind=ExportJob.Kinds.ANALYTICS_REPORT,
                       export_key=CASHFLOW_EXPORT_KEY, parameters=filters)


def _create_job(*, business, actor, kind, export_key, parameters, row_count=0):
    job = ExportJob.objects.create(
        business=business,
        actor=actor,
        kind=kind,
        export_key=export_key,
        parameters_json=parameters,
        row_count=row_count,
    )
    from apps.core.tasks import process_export_job_task

    transaction.on_commit(lambda: process_export_job_task.delay(job.id))
    return job


def process_export_job(job_id):
    claim_token = uuid.uuid4()
    stale_before = timezone.now() - timezone.timedelta(seconds=settings.EXPORT_STALE_SECONDS)
    claimed = ExportJob.objects.filter(id=job_id).filter(
        Q(status=ExportJob.Statuses.PENDING)
        | Q(status=ExportJob.Statuses.RUNNING, started_at__lt=stale_before)
    ).update(
        status=ExportJob.Statuses.RUNNING,
        started_at=timezone.now(),
        claim_token=claim_token,
        error="",
    )
    if not claimed:
        return ExportJob.objects.filter(id=job_id).first()
    owned = ExportJob.objects.filter(id=job_id, status=ExportJob.Statuses.RUNNING, claim_token=claim_token)
    job = owned.select_related("business", "actor").first()
    if job is None:
        return ExportJob.objects.filter(id=job_id).first()
    output_name = None
    published = False
    try:
        from apps.core.export_access import export_access_fingerprint

        fingerprint = export_access_fingerprint(job, job.actor)
        resource = export_resource(job.export_key)
        result_parameters = {}
        if (
            job.actor is None
            or resource is None
            or not resource_is_enabled(job.business, resource)
            or not can(job.actor, job.business, resource, Actions.VIEW).allowed
        ):
            raise PermissionDenied("Export access is no longer available.")
        if job.kind == ExportJob.Kinds.ENTITY:
            if entity_export_queryset(job.business, job.export_key, user=job.actor).count() > settings.EXPORT_MAX_ROWS:
                raise ValidationError({"export": f"Export cannot exceed {settings.EXPORT_MAX_ROWS} rows."})
            response = export_entity_response(job.business, job.export_key, user=job.actor)
        elif job.kind == ExportJob.Kinds.ANALYTICS_REPORT and job.export_key == CASHFLOW_EXPORT_KEY:
            from apps.payments.cashflow_exports import export_cashflow_job

            response, control = export_cashflow_job(job.business, job.actor, job.parameters_json)
            result_parameters["cashflow_control"] = control
        elif job.kind == ExportJob.Kinds.ANALYTICS_REPORT:
            from apps.analytics.reports import export_report_csv

            response = export_report_csv(
                job.business,
                job.export_key,
                user=job.actor,
                start_date=parse_date(job.parameters_json.get("start", "")),
                end_date=parse_date(job.parameters_json.get("end", "")),
            )
        else:
            raise ValidationError("Unsupported export job kind.")
        content = bytes(response.content)
        row_count = _csv_row_count(content)
        if job.kind == ExportJob.Kinds.ENTITY and row_count > settings.EXPORT_MAX_ROWS:
            raise ValidationError({"export": f"Export cannot exceed {settings.EXPORT_MAX_ROWS} rows."})
        if export_access_fingerprint(job, job.actor) != fingerprint:
            raise PermissionDenied("Export access changed during generation. Request a new export.")
        job.parameters_json = {**job.parameters_json, **result_parameters, "access_fingerprint_v1": fingerprint}
        filename = f"{job.export_key}-{job.id}-{claim_token.hex}.csv"
        job.result_file.save(filename, ContentFile(content), save=False)
        output_name = job.result_file.name
        published = owned.update(result_file=output_name, parameters_json=job.parameters_json,
            row_count=row_count, status=ExportJob.Statuses.SUCCEEDED,
            completed_at=timezone.now(), error="", updated_at=timezone.now()) == 1
    except Exception as exc:
        logger.exception("exports.job_failed", extra={"export_job_id": job.id})
        owned.update(status=ExportJob.Statuses.FAILED, completed_at=timezone.now(),
            error=sanitize_error_text(str(exc), max_length=1000), updated_at=timezone.now())
    finally:
        if output_name and not published:
            try:
                job.result_file.storage.delete(output_name)
            except Exception:
                logger.exception("exports.output_cleanup_failed", extra={"export_job_id": job.id})
    return ExportJob.objects.filter(id=job_id).first()


def process_due_export_jobs(limit=50):
    stale_before = timezone.now() - timezone.timedelta(seconds=settings.EXPORT_STALE_SECONDS)
    job_ids = list(
        ExportJob.objects.filter(
            Q(status=ExportJob.Statuses.PENDING)
            | Q(status=ExportJob.Statuses.RUNNING, started_at__lt=stale_before)
        )
        .order_by("created_at")
        .values_list("id", flat=True)[: max(1, min(int(limit or 50), 200))]
    )
    return [process_export_job(job_id) for job_id in job_ids]
