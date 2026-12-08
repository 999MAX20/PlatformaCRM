"""Read-only Formy sources. CRM facts are resolved from authorized selectors."""
import hashlib
import json
import re

from django.db.models import F, Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.accounts.models import User
from apps.ai_core.crm_tools import scoped_entities
from apps.ai_core.voice_clinic_schedule import offer_rows, shift_rows
from apps.ai_core.voice_policy import voice_branch
from apps.ai_core.workflows import assert_employee_tool
from apps.branches.access import accessible_branches, assert_all_branch_access
from apps.branches.schedule import branch_opening_hours
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import RolePermission
from apps.businesses.profiles import profile_spec
from apps.core.domain_errors import ModuleDisabled
from apps.medical.models import MedicalRoleAssignment
from apps.scheduling.availability import business_zone


PATTERNS = {
    "doctor_count": (
        r"сколькой? (?:у нас |в (?:нашей )?клинике )?врачей(?: сейчас)?(?: работает)?(?: (?:у нас|в (?:нашей )?(?:клинике|стоматологии)))?",
        r"(?:біздің )?клиникада (?:қазір )?(?:қанша|неше) дәрігер(?: жұмыс істейді| бар)?",
        r"how many doctors (?:are (?:working )?|work )(?:at|in) (?:our|the|my) clinic(?: now)?",
    ),
    "patient_count": (
        r"сколько (?:у нас )?(?:активных )?(?:пациентов|клиентов)(?: (?:у нас|в (?:нашей )?клинике))?",
        r"(?:біздің )?клиникада (?:қанша|неше) пациент(?: бар)?",
        r"how many (?:active )?(?:patients|clients) (?:do we have|are there)",
    ),
    "clinic_profile": (
        r"(?:расскажи(?:те)?|что (?:ты )?можешь (?:мне )?рассказать) (?:мне )?о (?:моей |нашей |этой )?(?:клинике|стоматологии)",
        r"(?:біздің )?клиника туралы (?:айтып бер(?:іңіз)?|не айтасың)",
        r"(?:tell me about|summarize) (?:my|our|the) (?:dental )?clinic",
    ),
    "hours_today": (
        r"(?:какие часы работы(?: клиники)? сегодня|как (?:наша )?клиника работает сегодня|до скольки (?:мы |клиника )?работаем? сегодня)",
        r"клиника бүгін (?:қалай|сағат нешеге дейін) жұмыс істейді",
        r"(?:what are (?:the |our )?(?:clinic )?opening hours|when does the clinic close) today",
    ),
    "clinic_services": (
        r"(?:покажи(?:те)? услуги клиники|какие услуги (?:доступны|есть)(?: (?:в клинике|в филиале|у нас))?)",
        r"(?:қолжетімді қызметтерді көрсет(?:іңіз)?|клиникада қандай қызметтер бар)",
        r"(?:show (?:me )?(?:the )?clinic services|what services are available)",
    ),
    "doctor_shifts_today": (
        r"(?:(?:кто из врачей|какие врачи) (?:сегодня на смене|на смене сегодня)|покажи(?:те)? смены врачей на сегодня)",
        r"бүгін қандай дәрігерлер ауысымда",
        r"(?:which doctors are on shift today|show (?:the )?doctor shifts for today)",
    ),
    "doctor_shifts_now": (
        r"(?:(?:кто из врачей|какие врачи|сколько врачей) (?:сейчас на смене|на смене сейчас)|кто сейчас из врачей на смене)",
        r"қазір (?:қандай|қанша) дәрігер(?:лер)? ауысымда",
        r"(?:(?:which|how many) doctors are on shift (?:right )?now|who is on shift now)",
    ),
}

CLINIC_FACT_ROUTE = (
    ' For a read of clinic details, active doctors on the staff roster, accessible patient card counts, '
    'today\'s clinic opening hours, available clinic services or doctor shifts today or now, '
    'return intent answer with read {"entity":"clinic_facts","query":"<key>"}. '
    f'Allowed keys: {", ".join(PATTERNS)}. Set period to null and omit other read fields. '
    'Use doctor_count for the staff roster and doctor_shifts_today or doctor_shifts_now for scheduled staffing. '
    'For a different date, a named branch outside the current branch context, or a branch-specific patient count, ask for clarification.'
)

COPY = {
    "ru": {
        "denied": "Для этого ответа у вас нет доступа к необходимым данным CRM.",
        "doctor_count": "Действующих назначений врача: {count}. Показатель отражает состав команды. Смены учитываются отдельно.",
        "patient_count": "Доступных вам активных карточек пациентов в CRM: {count}.",
        "settings": "Настройки клиники", "team": "Команда клиники · назначения врачей",
        "patients": "Карточки пациентов в CRM", "schedule": "Часы работы филиалов",
        "profile": "{name}. Часовой пояс: {zone}. Доступных активных филиалов: {count}.",
        "hours": "Часы работы на {date} ({zone})", "closed": "Рабочие часы не заданы",
        "no_branches": "Доступных активных филиалов нет.",
        "many_branches": "Выберите филиал в календаре, чтобы узнать его часы работы.",
        "profile_only": "Эти ответы о клинике доступны в профиле стоматологии.",
        "clinic_services": "Активные услуги по доступным филиалам",
        "doctor_shifts_today": "Врачи на смене по графику на {date} ({zone})",
        "doctor_shifts_now": "Врачи на смене сейчас · {date} ({zone})",
        "offers": "Каталог услуг филиалов", "shifts": "Смены и часы работы филиалов",
        "choose_branch": "Выберите филиал в календаре и повторите вопрос.",
        "zero_services": "Активных услуг нет", "zero_shifts": "Врачей на смене нет",
        "remaining": "ещё {count}",
    },
    "kk": {
        "denied": "Бұл жауапқа қажетті CRM деректеріне қол жеткізе алмайсыз.",
        "doctor_count": "Дәрігер рөлі белсенді қызметкерлер: {count}. Бұл команда құрамы. Ауысымдар бөлек есептеледі.",
        "patient_count": "CRM жүйесінде сізге қолжетімді белсенді пациент карталары: {count}.",
        "settings": "Клиника баптаулары", "team": "Клиника командасы · дәрігер рөлдері",
        "patients": "CRM жүйесіндегі пациент карталары", "schedule": "Филиалдардың жұмыс уақыты",
        "profile": "{name}. Уақыт белдеуі: {zone}. Қолжетімді белсенді филиалдар: {count}.",
        "hours": "{date} күнгі жұмыс уақыты ({zone})", "closed": "Жұмыс уақыты белгіленбеген",
        "no_branches": "Қолжетімді белсенді филиалдар жоқ.",
        "many_branches": "Жұмыс уақытын білу үшін күнтізбеде филиалды таңдаңыз.",
        "profile_only": "Клиника туралы бұл жауаптар стоматология профилінде қолжетімді.",
        "clinic_services": "Қолжетімді филиалдардағы белсенді қызметтер",
        "doctor_shifts_today": "{date} күнгі кесте бойынша ауысымдағы дәрігерлер ({zone})",
        "doctor_shifts_now": "Қазір ауысымдағы дәрігерлер · {date} ({zone})",
        "offers": "Филиалдар қызметтерінің каталогы", "shifts": "Филиалдардың ауысымдары мен жұмыс уақыты",
        "choose_branch": "Күнтізбеде филиалды таңдап, сұрақты қайталаңыз.",
        "zero_services": "Белсенді қызметтер жоқ", "zero_shifts": "Ауысымда дәрігерлер жоқ",
        "remaining": "тағы {count}",
    },
    "en": {
        "denied": "Your role does not have access to the CRM data needed for this answer.",
        "doctor_count": "Staff with an active doctor assignment: {count}. This is the clinic roster. Shift staffing is separate.",
        "patient_count": "Active patient cards you can access in the CRM: {count}.",
        "settings": "Clinic settings", "team": "Clinic team · doctor assignments",
        "patients": "CRM patient cards", "schedule": "Branch opening hours",
        "profile": "{name}. Time zone: {zone}. Active branches you can access: {count}.",
        "hours": "Opening hours on {date} ({zone})", "closed": "No working hours configured",
        "no_branches": "There are no accessible active branches.",
        "many_branches": "Select a branch in the calendar to check its opening hours.",
        "profile_only": "These clinic answers are available in the dentistry profile.",
        "clinic_services": "Active services in accessible branches",
        "doctor_shifts_today": "Doctors scheduled on {date} ({zone})",
        "doctor_shifts_now": "Doctors on shift now · {date} ({zone})",
        "offers": "Branch service catalog", "shifts": "Branch shifts and opening hours",
        "choose_branch": "Select a branch in the calendar and ask again.",
        "zero_services": "No active services", "zero_shifts": "No doctors on shift",
        "remaining": "{count} more",
    },
}


def local_clinic_fact(turn):
    if turn.conversation.kind != "voice" or turn.mode != "work":
        return None
    text = " ".join(turn.message.casefold().split()).rstrip(".?!…")
    return next((kind for kind, patterns in PATTERNS.items()
                 if any(re.fullmatch(pattern, text) for pattern in patterns)), None)


def _doctor_assignments(business, user, *, require_active_login=True):
    permission = assert_can(user, business, Resources.TEAM, Actions.VIEW)
    if permission.scope != RolePermission.Scopes.BUSINESS:
        raise PermissionDenied()
    assert_resource_enabled(business, "medical_records")
    assignments = MedicalRoleAssignment.objects.filter(
        kind=MedicalRoleAssignment.Kinds.DOCTOR,
        member__business=business,
        member__user__is_superuser=False, business_role__business=business,
        business_role__is_active=True, revoked_at__isnull=True, granted_at__lte=timezone.now(),
    ).exclude(member__user__role__in=(User.Roles.PLATFORM_ADMIN, User.Roles.PLATFORM_MANAGER)).exclude(
        granted_by_id=F("member__user_id"))
    if require_active_login:
        assignments = assignments.filter(member__is_active=True, member__user__is_active=True)
    return assignments


def _doctor_count(turn, user):
    thread = turn.conversation
    business = thread.business
    assignments = _doctor_assignments(business, user)
    selected = turn.context_json.get("current_branch")
    branch = voice_branch(thread, user, selected) if selected else None
    if branch is None:
        assert_all_branch_access(user, business)
    if branch:
        assignments = assignments.filter(Q(all_branches=True) | Q(branches=branch))
    return {"count": assignments.values("member_id").distinct().count(),
            "branch": branch.name if branch else ""}


def _patient_count(turn, user):
    business = turn.conversation.business
    # Contacts do not have a branch FK. Keep the current CRM selector and
    # require network scope before using it as an aggregate across branches.
    assert_all_branch_access(user, business)
    return {"count": scoped_entities(business, user, "clients").count()}


def _clinic_details(turn, user, kind):
    thread = turn.conversation
    business = thread.business
    zone = business_zone(business)
    branches = accessible_branches(user, business, active_only=True)
    if kind == "clinic_profile":
        assert_can(user, business, Resources.SETTINGS, Actions.VIEW)
        data = {"name": business.name, "zone": str(zone), "count": branches.count()}
        for key, selector in (("doctor_count", _doctor_count), ("patient_count", _patient_count)):
            try:
                data[key] = selector(turn, user)
            except (ModuleDisabled, PermissionDenied):
                continue
        return data
    assert_can(user, business, Resources.CLINIC_SERVICES if kind == "clinic_services" else Resources.CLINIC_SCHEDULE, Actions.VIEW)
    doctors = _doctor_assignments(business, user, require_active_login=False) if kind.startswith("doctor_shifts_") else None
    selected = turn.context_json.get("current_branch")
    if selected:
        branches = branches.filter(pk=voice_branch(thread, user, selected).pk)
    locations = list(branches.order_by("pk")[:11])
    now = timezone.localtime(timezone.now(), zone)
    data = {"many": len(locations) > 10, "rows": []}
    if kind != "clinic_services":
        data.update(date=now.strftime("%d.%m.%Y"), zone=str(zone))
    if data["many"]:
        return data
    if kind == "clinic_services":
        data["rows"] = offer_rows(business, locations)
    elif doctors is not None:
        data["rows"] = shift_rows(business, locations, doctors, now, only_current=kind == "doctor_shifts_now")
    else:
        data["rows"] = [(branch.name, branch_opening_hours(branch, now.date())) for branch in locations]
    return data


def clinic_facts_available(business):
    profile = profile_spec(business)
    return profile is not None and profile.key == "dentistry"


def _facts(turn, user, kind):
    if not clinic_facts_available(turn.conversation.business):
        raise PermissionDenied()
    assert_employee_tool(turn.conversation.business, "crm_read")
    if kind == "doctor_count":
        return _doctor_count(turn, user)
    if kind == "patient_count":
        return _patient_count(turn, user)
    return _clinic_details(turn, user, kind)


def _digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def can_read_clinic_fact(turn, user, proof):
    kind = proof.get("kind")
    if kind not in PATTERNS:
        return False
    try:
        return _digest(_facts(turn, user, kind)) == proof.get("digest")
    except (ModuleDisabled, PermissionDenied):
        return False


def prepare_clinic_fact(turn, kind, language):
    copy = COPY.get(language, COPY["ru"])
    if not clinic_facts_available(turn.conversation.business):
        return {"response": copy["profile_only"], "context": {"provider_state": "no_data"}}
    try:
        data = _facts(turn, turn.conversation.owner, kind)
    except (ModuleDisabled, PermissionDenied):
        return {"response": copy["denied"], "context": {"provider_state": "no_data"}}
    if kind == "clinic_profile":
        response = [copy["profile"].format(**data)]
        sources = ["settings"]
        for metric, source in (("doctor_count", "team"), ("patient_count", "patients")):
            if metric in data:
                item = data[metric]
                line = copy[metric].format(**item)
                response.append(f"{item['branch']} · {line}" if item.get("branch") else line)
                sources.append(source)
    elif kind == "hours_today":
        sources = ["schedule"]
        response = [copy["hours"].format(**data)]
        if data["many"]:
            response = [copy["many_branches"]]
        elif not data["rows"]:
            response = [copy["no_branches"]]
        else:
            for label, intervals in data["rows"]:
                hours = ", ".join(f"{slot['start']}–{slot['end']}" for slot in intervals) or copy["closed"]
                response.append(f"{label} · {hours}")
    elif kind in {"clinic_services", "doctor_shifts_today", "doctor_shifts_now"}:
        services = kind == "clinic_services"
        sources = ["offers" if services else "shifts"]
        if data["many"]:
            response = [copy["choose_branch"]]
        elif not data["rows"]:
            response = [copy["no_branches"]]
        else:
            response = [copy[kind].format(**data)]
            for row in data["rows"]:
                names = list(row["names"])
                if row["count"] > len(names):
                    names.append(copy["remaining"].format(count=row["count"] - len(names)))
                detail = f"{row['count']} · {', '.join(names)}" if names else copy["zero_services" if services else "zero_shifts"]
                response.append(f"{row['branch']} · {detail}")
    else:
        sources = ["team" if kind == "doctor_count" else "patients"]
        line = copy[kind].format(**data)
        response = [f"{data['branch']} · {line}" if data.get("branch") else line]
    return {"response": "\n".join(response),
            "sources": [{"id": f"clinic:{source}", "label": copy[source]} for source in sources],
            "context": {"clinic_fact": {"kind": kind, "digest": _digest(data)}, "provider_state": "ready"}}
