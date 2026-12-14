import type { Id } from "./core";
import type { Business } from "./business";

export type User = {
  id: Id;
  email: string;
  full_name?: string;
  phone?: string;
  role?: "platform_admin" | "platform_manager" | "business_owner" | "business_manager" | "business_operator" | "manager" | "admin" | "operator" | "specialist" | "marketer" | "accountant" | "support" | "staff" | "doctor";
  is_platform_user?: boolean;
  is_platform_admin?: boolean;
  is_merchant_user?: boolean;
  is_business_manager?: boolean;
};

export type CurrentUser = User & {
  businesses: Business[];
  business_access_revoked?: boolean;
  memberships?: BusinessMembershipSummary[];
  effective_permissions?: Record<string, EffectivePermission[]>;
  capabilities?: Record<string, BusinessCapabilitySummary>;
  preferences?: UserPreference;
  social_identities?: SocialIdentitySummary[];
  is_platform_user: boolean;
  is_merchant_user: boolean;
  is_business_manager: boolean;
};

export type UserPreference = {
  language: "ru" | "kk" | "en";
  timezone: string;
  start_page: "dashboard" | "conversations" | "tasks" | "calendar" | "leads";
  created_at?: string;
  updated_at?: string;
};

export type SocialIdentitySummary = {
  provider: "google" | "apple";
  email: string;
  email_verified: boolean;
  created_at: string;
  updated_at: string;
};

export type EffectivePermission = {
  resource: string;
  action: string;
  scope: "none" | "own" | "team" | "business";
};

export type BusinessMembershipSummary = {
  business: Id;
  role: "employee" | "owner" | "admin" | "manager" | "operator" | "specialist" | "marketer" | "accountant" | "support" | "staff" | "doctor";
  business_role: Id | null;
  business_role_name: string;
  business_role_system_key?: BusinessMembershipSummary["role"] | "";
  is_active: boolean;
  staff_position?: StaffPosition | "";
};

export type BusinessCapabilitySummary = {
  business: Id;
  business_type: Business["business_type"];
  workflow_mode: "appointment_first" | "standard_crm" | string;
  profile?: { key: string; version: number; assigned_at: string } | null;
  medical_workspace?: { patient_data: boolean; record_registry: boolean; form_057: boolean; local_appointment_overview?: boolean; director?: boolean; print_ready?: boolean; booking_printables?: boolean };
  colleague_data?: boolean;
  modules: Record<
    | "inbox"
    | "leads"
    | "clients"
    | "appointments"
    | "tasks"
    | "deals"
    | "analytics"
    | "ai"
    | "automations"
    | "integrations"
    | string,
    boolean
  >;
};

export type BusinessRole = {
  id: Id;
  business: Id;
  name: string;
  preset_key: string;
  description: string;
  permissions_json: Record<string, unknown>;
  is_system: boolean;
  is_active: boolean;
  permissions: RolePermission[];
  created_at: string;
  updated_at: string;
};

export type RolePermission = {
  id: Id;
  business_role: Id;
  resource: string;
  action: string;
  scope: "none" | "own" | "team" | "business";
  is_allowed: boolean;
  created_at: string;
  updated_at: string;
};

export type TeamDepartment = {
  id: Id;
  business: Id;
  name: string;
  description: string;
  is_active: boolean;
  members_count?: number;
  created_at: string;
  updated_at: string;
};

export type BranchAccessSelection = { all_branches: boolean; branch_ids: Id[] };

export type StaffPosition = "administrator" | "doctor" | "assistant" | "accountant";
export type ColleagueSection = "appointments" | "payments" | "medical_records";
export type ColleagueGrant = { member_id: Id } & Record<ColleagueSection, boolean>;

export type TeamMember = {
  colleague_access?: ColleagueGrant[];
  staff_position?: StaffPosition | "";
  suggested_staff_position?: StaffPosition | "";
  clinical_branch_ids?: number[] | null;
  access_cells?: Pick<RolePermission, "resource" | "action" | "scope">[];
  branch_access?: BranchAccessSelection;
  id: Id;
  business: Id;
  user: User;
  role: BusinessMembershipSummary["role"];
  business_role: Id | null;
  business_role_name?: string;
  teams?: { id: Id; name: string; is_lead: boolean }[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type BusinessInvitation = {
  colleague_access?: ColleagueGrant[];
  staff_position?: StaffPosition | "";
  granted_access?: Pick<RolePermission, "resource" | "action" | "scope">[];
  source_role_id?: Id | null;
  branch_access?: BranchAccessSelection | null;
  id: Id;
  business: Id;
  business_name?: string;
  email: string;
  phone: string;
  telegram: string;
  full_name: string;
  role: BusinessMembershipSummary["role"];
  business_role: Id | null;
  business_role_name?: string | null;
  invited_by: Id | null;
  invited_by_email?: string | null;
  delivery_channel: "email" | "whatsapp" | "telegram" | "manual";
  delivery_status?: "not_requested" | "pending" | "accepted" | "failed";
  delivery_attempted_at?: string | null;
  delivery_error?: string;
  token: string;
  invite_path: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  status: "pending" | "accepted" | "revoked" | "expired";
  created_at: string;
  updated_at: string;
};
