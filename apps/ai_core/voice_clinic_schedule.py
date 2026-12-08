"""Authorized branch catalog and staffing data for Formy clinic answers."""
from collections import defaultdict

from apps.branches.catalog import booking_assignments, booking_offers
from apps.branches.schedule import staff_shift_windows


DISPLAY_LIMIT = 12


def offer_rows(business, branches):
    by_branch = defaultdict(dict)
    for row in booking_offers(branches):
        if row.service.business_id == business.pk:
            by_branch[row.branch_id][row.service_id] = row.service.name
    return _branch_rows(branches, by_branch)


def shift_rows(business, branches, doctors, now, *, only_current):
    network = set()
    branch_members = defaultdict(set)
    for user_id, all_branches, branch_id in doctors.values_list("member__user_id", "all_branches", "branches__pk"):
        if all_branches:
            network.add(user_id)
        elif branch_id is not None:
            branch_members[branch_id].add(user_id)
    by_branch = defaultdict(dict)
    for assignment in booking_assignments(branches):
        resource = assignment.resource
        user_id = resource.linked_user_id
        if (resource.business_id != business.pk or resource.archived_at is not None
                or (user_id not in network and user_id not in branch_members[assignment.branch_id])):
            continue
        windows = staff_shift_windows(assignment.branch, resource, now.date())
        if only_current:
            windows = [(start, end) for start, end in windows if start <= now < end]
        if not windows:
            continue
        schedules = by_branch[assignment.branch_id]
        _, times = schedules.setdefault(user_id, (resource.name, set()))
        times.update(f"{start:%H:%M}–{end:%H:%M}" for start, end in windows)
    return _branch_rows(branches, {
        branch_id: {user_id: f"{label} ({', '.join(sorted(times))})"
                    for user_id, (label, times) in schedules.items()}
        for branch_id, schedules in by_branch.items()
    })


def _branch_rows(branches, records):
    rows = []
    for branch in branches:
        names = sorted(records.get(branch.pk, {}).values(), key=str.casefold)
        rows.append({"branch": branch.name, "count": len(names), "names": names[:DISPLAY_LIMIT]})
    return rows
