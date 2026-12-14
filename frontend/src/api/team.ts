import { apiClient, unwrapList } from "./client";
import type { PaginatedResponse } from "./client";
import type { BusinessInvitation, BusinessMembershipSummary, BusinessRole, Id, RolePermission, StaffPosition, TeamDepartment, TeamMember } from "../types";
import type { ColleagueGrant } from "../types/identity";
import { createCrudApi } from "./crud";

export type AccessCell = Pick<RolePermission, "resource" | "action" | "scope">;
export type RoleUsage = { members: { id: Id; name: string }[]; invitations: { id: Id; name: string }[] };

export type PermissionCatalog = {
  dental_actions?: (Pick<AccessCell, "resource" | "action"> & { positions: StaffPosition[] })[];
  role_presets?: Record<string, Record<string, unknown>>;
  resources: { resource: string; actions: string[] }[];
  scopes: { value: string; label: string }[];
};

export const teamApi = {
  createSettingsRole: async (payload: { business: Id; name: string; cells: AccessCell[] }) =>
    (await apiClient.post<BusinessRole>("/api/team/roles/settings/", payload)).data,
  editSettingsRole: async ({ id, ...payload }: { id: Id; name?: string; cells?: AccessCell[] }) =>
    (await apiClient.patch<BusinessRole>(`/api/team/roles/${id}/settings/`, payload)).data,
  settingsRoleUsage: async (id: Id) =>
    (await apiClient.get<RoleUsage>(`/api/team/roles/${id}/usage/`)).data,
  removeSettingsRole: async ({ id, ...payload }: { id: Id; replacement?: Id; members: Id[]; invitations: Id[] }) =>
    (await apiClient.post(`/api/team/roles/${id}/replace-and-remove/`, payload)).data,
  allMembers: (business?: Id) => createCrudApi<TeamMember>("/api/team/members/").listAll({ business }),
  allRoles: (business?: Id) => createCrudApi<BusinessRole>("/api/team/roles/").listAll({ business }),
  createInvitationTemplate: async ({ business, name }: { business: Id; name: string }) => {
    const { data } = await apiClient.post<BusinessRole>("/api/team/roles/", {
      business, name, preset_key: "invitation-template",
    });
    return data;
  },
  allInvitations: (business?: Id) => createCrudApi<BusinessInvitation>("/api/team/invitations/").listAll({ business }),
  allDepartments: (business?: Id) => createCrudApi<TeamDepartment>("/api/team/departments/").listAll({ business }),
  members: async (business?: Id) => {
    const { data } = await apiClient.get<TeamMember[] | PaginatedResponse<TeamMember>>("/api/team/members/", {
      params: business ? { business } : undefined,
    });
    return unwrapList(data);
  },
  updateMember: async ({ id, payload }: { id: Id; payload: Partial<TeamMember> }) => {
    const { data } = await apiClient.patch<TeamMember>(`/api/team/members/${id}/`, payload);
    return data;
  },
  updateIndividualAccess: async ({ id, updatedAt, cells, position, colleagueAccess, useEmployeeBranches }: {
    id: Id; updatedAt: string; cells: AccessCell[]; position?: StaffPosition | ""; colleagueAccess?: ColleagueGrant[]; useEmployeeBranches?: boolean;
  }) => {
    const { data } = await apiClient.post<TeamMember>(`/api/team/members/${id}/individual-access/`, {
      expected_updated_at: updatedAt, cells, staff_position: position, colleague_access: colleagueAccess,
      use_employee_branches: useEmployeeBranches,
    });
    return data;
  },
  invitations: async (business?: Id) => {
    const { data } = await apiClient.get<BusinessInvitation[] | PaginatedResponse<BusinessInvitation>>("/api/team/invitations/", {
      params: business ? { business } : undefined,
    });
    return unwrapList(data);
  },
  createInvitation: async (payload: {
    business: Id;
    email: string;
    phone?: string;
    telegram?: string;
    full_name?: string;
    staff_position?: StaffPosition;
    access_cells: AccessCell[];
    colleague_access?: ColleagueGrant[];
    role?: BusinessMembershipSummary["role"];
    business_role?: Id | null;
    branch_access?: BusinessInvitation["branch_access"];
    delivery_channel?: BusinessInvitation["delivery_channel"];
  }) => {
    const { data } = await apiClient.post<BusinessInvitation>("/api/team/invitations/", payload);
    return data;
  },
  revokeInvitation: async (id: Id) => {
    const { data } = await apiClient.post<BusinessInvitation>(`/api/team/invitations/${id}/revoke/`);
    return data;
  },
  resendInvitation: async ({ id, revision }: { id: Id; revision: string }) => {
    const { data } = await apiClient.post<BusinessInvitation>(`/api/team/invitations/${id}/resend/`, { revision });
    return data;
  },
  previewInvitation: async (token: string) => {
    const { data } = await apiClient.get<Pick<BusinessInvitation, "business" | "business_name" | "email" | "full_name" | "status" | "expires_at" | "staff_position"> & { business_type?: string; requires_authentication: boolean; access_summary?: { resource: string; action: string; scope: RolePermission["scope"] }[] }>(
      `/api/team/invitations/preview/${token}/`,
    );
    return data;
  },
  acceptInvitation: async ({ token, password, full_name, phone }: { token: string; password?: string; full_name?: string; phone?: string }) => {
    const { data } = await apiClient.post<{ ok: boolean; business: Id; email: string }>("/api/team/invitations/accept/", {
      token,
      password,
      full_name,
      phone,
    });
    return data;
  },
  roles: async (business?: Id) => {
    const { data } = await apiClient.get<BusinessRole[] | PaginatedResponse<BusinessRole>>("/api/team/roles/", {
      params: business ? { business } : undefined,
    });
    return unwrapList(data);
  },
  updateRole: async ({ id, payload }: { id: Id; payload: Partial<BusinessRole> }) => {
    const { data } = await apiClient.patch<BusinessRole>(`/api/team/roles/${id}/`, payload);
    return data;
  },
  updatePermission: async ({ id, payload }: { id: Id; payload: Partial<RolePermission> }) => {
    const { data } = await apiClient.patch<RolePermission>(`/api/team/role-permissions/${id}/`, payload);
    return data;
  },
  createPermission: async (payload: Pick<RolePermission, "business_role" | "resource" | "action" | "scope" | "is_allowed">) => {
    const { data } = await apiClient.post<RolePermission>("/api/team/role-permissions/", payload);
    return data;
  },
  updateVisibility: async ({ id, permission_ids, scope }: { id: Id; permission_ids: Id[]; scope: RolePermission["scope"] }) => {
    const { data } = await apiClient.post<BusinessRole>(`/api/team/roles/${id}/visibility/`, { permission_ids, scope });
    return data;
  },
  departments: async (business?: Id) => {
    const { data } = await apiClient.get<TeamDepartment[] | PaginatedResponse<TeamDepartment>>("/api/team/departments/", {
      params: business ? { business } : undefined,
    });
    return unwrapList(data);
  },
  createDepartment: async (payload: Pick<TeamDepartment, "business" | "name" | "description">) => {
    const { data } = await apiClient.post<TeamDepartment>("/api/team/departments/", payload);
    return data;
  },
  catalog: async () => {
    const { data } = await apiClient.get<PermissionCatalog>("/api/team/permissions/catalog/");
    return data;
  },
};
