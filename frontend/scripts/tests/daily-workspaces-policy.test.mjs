import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../src/", import.meta.url);

async function source(path) {
  return readFile(new URL(path, root), "utf8");
}

test("capability-aware permissions hide disabled daily modules before role grants", async () => {
  const permissions = await source("lib/permissions.ts");
  assert.match(permissions, /if \(!isBusinessResourceEnabled\(user, businessId, resource\)\) return false;/);
  assert.match(permissions, /deals:\s*"deals"/);
  assert.match(permissions, /if \(role === "staff" \|\| role === "doctor"\) return "specialist";/);
});

test("command palette reuses permission and capability policy for commands and entity queries", async () => {
  const palette = await source("components/layout/CommandPalette.tsx");
  const clientSearch = await source("hooks/useClientSearch.ts");
  const recordSearch = await source("hooks/useRecordSearch.ts");

  assert.match(palette, /hasPermission\(user, businessId, command\.resource, command\.action\)/);
  assert.match(palette, /id: "create-record"[^\n]+resource: "appointments", action: "create"/);
  assert.match(palette, /id: "open-settings"[^\n]+resource: "settings", action: "update"/);
  assert.match(palette, /id: "open-records"[^\n]+resource: "appointments"/);
  assert.match(palette, /id: "open-ai-agents"[^\n]+resource: "ai_automation"/);
  assert.match(palette, /clients: false/);
  assert.match(palette, /useClientSearch\(query\)/);
  assert.match(palette, /data: clientSearch\.clients/);
  assert.match(clientSearch, /hasPermission\(user, businessId, "clients", "view"\)/);
  assert.match(clientSearch, /enabled: enabled && allowed/);
  assert.match(clientSearch, /clients: allowed && !waiting && !result\.isError/);
  assert.match(palette, /leads: false/);
  assert.match(palette, /useRecordSearch\(query\)/);
  assert.match(recordSearch, /hasPermission\(user, business\.id, "appointments", "view"\)/);
  assert.match(recordSearch, /enabled: enabled && allowed/);
  assert.match(recordSearch, /records: enabled && allowed && !waiting && !result\.isError/);
  assert.match(palette, /services: canViewServices/);
  assert.match(palette, /recordSearch\.records\.map/);
  assert.match(palette, /canViewClients \? clients\.data \|\| \[\] : \[\]/);
  assert.match(palette, /canViewServices \? services\.data \|\| \[\] : \[\]/);
});

test("daily workspaces preserve recoverable and role-valid actions", async () => {
  const [tasks, calendar, appointmentAccess, conversations, conversationList, inboxQueries] = await Promise.all([
    source("features/tasks/TasksPage.tsx"),
    source("features/calendar/CalendarPage.tsx"),
    source("features/calendar/appointmentAccess.ts"),
    source("features/conversations/ConversationsPage.tsx"),
    source("features/conversations/components/ConversationListPane.tsx"),
    source("features/conversations/useInboxQueries.ts"),
  ]);

  assert.match(tasks, /primaryAction:\s*canCreate/);
  assert.match(tasks, /enabled: scope === "all" && canUpdate/);
  assert.match(tasks, /scope === "all" && canUpdate \? <div/);
  assert.match(calendar, /data-testid="calendar-error-state"/);
  assert.match(calendar, /primaryAction:\s*canCreateAppointment/);
  assert.match(calendar, /canAccessAppointmentAction/);
  assert.match(appointmentAccess, /resource\?\.linked_user/);
  assert.match(appointmentAccess, /scope !== "own"/);
  assert.match(conversations, /data-testid="inbox-error-state"/);
  assert.match(conversations, /useInboxQueries\(/);
  assert.match(inboxQueries, /businessConnectorsApi\.list/);
  assert.match(inboxQueries, /enabled: Boolean\(businessId && canViewIntegrations\)/);
  assert.match(inboxQueries, /retry:\s*false/);
  assert.match(conversations, /connector\.capability === "communications"/);
  assert.match(conversations, /canViewIntegrations \? communicationConnectors\.error : null/);
  assert.match(conversations, /communicationConnectors\.refetch\(\)/);
  assert.doesNotMatch(conversations, /!channel\.is_connected && channel\.total > 0/);
  assert.match(conversations, /!isIntegrationsAction\(action\.href\)/);
  assert.doesNotMatch(conversations, /onRetryLastMessage=/);
  assert.doesNotMatch(conversationList, /canRetryLastMessage\(conversation\)/);
  assert.match(conversationList, /testId="inbox-provider-status-unavailable"/);
  assert.match(conversationList, /data-testid="inbox-provider-status-retry"/);
  assert.match(conversationList, /t\("conversations\.channelStatusUnavailable"\)/);
});

test("owner dashboard fetches and renders capability-scoped daily modules", async () => {
  const [page, dashboard, queries, attention] = await Promise.all([
    source("features/dashboard/DashboardPage.tsx"),
    source("features/dashboard/OperationalDashboard.tsx"),
    source("features/dashboard/dashboardQueries.ts"),
    source("features/dashboard/DashboardAttention.tsx"),
  ]);

  assert.match(page, /useQuery\(workQueuesQuery\(business\?\.id\)\)/);
  assert.match(queries, /workQueuesApi\.get\(\{ business: business!, limit, workflow: "appointments" \}\)/);
  assert.doesNotMatch(page, /useCrmEntities|appointmentsApi\.list|tasksApi\.list/);
  for (const resource of ["appointments", "tasks", "conversations"]) {
    assert.ok(page.includes(`${resource}: permitted("${resource}")`));
  }
  assert.match(page, /leads: false, deals: false/);
  assert.match(dashboard, /access\[resource\] && data\.available\[resource\]/);
  assert.match(dashboard, /metrics\.filter\(metric => canSee\(metric\.resource\)\)/);
  assert.match(attention, /groups\.filter\(group => canSee\(group\.resource\) && group\.count > 0\)/);
  assert.match(attention, /access\[resource\] && data\.available\[resource\]/);
});

test("shared owner and manager operations render only after loading and error guards", async () => {
  const dashboard = await source("features/dashboard/OperationalDashboard.tsx");
  const readyMarker = dashboard.indexOf('data-testid="dashboard-operations"');
  const loadingGuard = dashboard.indexOf("if (loading || !data) return <LoadingState />");
  const errorGuard = dashboard.indexOf("if (error && (!data || denied))");
  assert.ok(errorGuard >= 0 && errorGuard < loadingGuard);
  assert.ok(loadingGuard >= 0 && loadingGuard < readyMarker);
  assert.doesNotMatch(dashboard, /summary\.[a-z_]+ \|\| 0/);
});

test("dashboard uses financial report and connector counts without a duplicate AI request", async () => {
  const page = await source("features/dashboard/DashboardPage.tsx");
  const owner = await source("features/dashboard/OwnerDashboard.tsx");
  const attention = await source("features/dashboard/DashboardAttention.tsx");
  assert.doesNotMatch(page, /aiApi|ownerDailyBrief/);
  assert.match(owner, /dashboard\?\.financial/);
  assert.match(owner, /financial\.state !== "unavailable"/);
  assert.match(attention, /connections\?\.health\?\.error/);
});
