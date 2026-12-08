import axios from "axios";

import { tokenStorage } from "../lib/storage";
import type { Business, CurrentUser } from "../types";
import { readSessionIdentity, SessionIdentityChangedError } from "./sessionIdentity";

const baseURL = import.meta.env.VITE_API_URL || "";
const cookieRequestOptions = { withCredentials: true, timeout: 20_000 };

// A refresh can commit token rotation before its cookie reaches the browser.
// Give the observed slow response time to finish before releasing the cookie lock.
const refreshResponseTimeout = 60_000;

type RefreshOperation = { operation_id: string; activity: boolean };
const refreshOperationKey = `platforma:refresh-operation:${baseURL}`;

function pendingRefreshOperation(): RefreshOperation | null {
  const raw = localStorage.getItem(refreshOperationKey);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as RefreshOperation;
    if (typeof value.activity === "boolean" && typeof value.operation_id === "string"
      && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value.operation_id)) return value;
  } catch { /* Invalid local state cannot select a server operation. */ }
  localStorage.removeItem(refreshOperationKey);
  return null;
}

function clearRefreshOperation(operation: RefreshOperation) {
  if (pendingRefreshOperation()?.operation_id === operation.operation_id) localStorage.removeItem(refreshOperationKey);
}

async function performRefreshOperation(generation: number | undefined, operation: RefreshOperation) {
  const options = await csrfCookieOptions(generation);
  // Persist only a nonce and activity intent. Credentials stay in memory/HttpOnly cookies.
  localStorage.setItem(refreshOperationKey, JSON.stringify(operation));
  try {
    const response = await axios.post<{ access: string }>(`${baseURL}/api/auth/token/refresh/`, operation,
      { ...options, timeout: refreshResponseTimeout });
    clearRefreshOperation(operation);
    return response;
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    if (status === 400 || status === 401) clearRefreshOperation(operation);
    throw error;
  }
}

async function settleInterruptedRefresh(generation: number | undefined) {
  const pending = pendingRefreshOperation();
  if (!pending) return;
  try {
    await performRefreshOperation(generation, pending);
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    if (status !== 400 && status !== 401) throw error;
  }
}

async function csrfCookieOptions(generation?: number) {
  // Fetch inside the serialized cookie operation: sibling tabs and expired
  // CSRF cookies must not leave this request using a stale cached token.
  const { data } = await axios.get<{ csrf_token: string }>(`${baseURL}/api/auth/csrf/`, cookieRequestOptions);
  if (generation !== undefined) assertCurrentSession(generation);
  if (!data.csrf_token) throw new Error("Missing authentication CSRF token");
  return { ...cookieRequestOptions, headers: { "X-CSRFToken": data.csrf_token } };
}

export function assertCurrentSession(generation: number | undefined) {
  if (generation !== tokenStorage.getGeneration()) {
    throw new axios.CanceledError("Authentication session changed");
  }
}

// Refresh/logout/login responses all mutate the same HttpOnly cookie. Preserve
// their order as well as guarding the in-memory token against late responses.
let cookieOperation: Promise<unknown> = Promise.resolve();
export function sessionCookieRequest<T>(generation: number | undefined, request: () => Promise<T>, recoverRefresh = true) {
  const execute = async () => {
    if (generation !== undefined) assertCurrentSession(generation);
    if (recoverRefresh) await settleInterruptedRefresh(generation);
    if (generation !== undefined) assertCurrentSession(generation);
    const response = await request();
    if (generation !== undefined) assertCurrentSession(generation);
    return response;
  };
  const result = cookieOperation.then(async (): Promise<T> => {
    if (navigator.locks) return await navigator.locks.request(`platforma:auth-cookie:${baseURL}`, execute);
    return await execute();
  });
  cookieOperation = result.catch(() => undefined);
  return result;
}

function beginLogin() {
  tokenStorage.clear();
  return tokenStorage.getGeneration();
}

function assertSameRefreshUser(access: string, originalAccess: string | null) {
  const previous = readSessionIdentity(originalAccess);
  const incoming = readSessionIdentity(access);
  if (previous?.sessionId && previous.sessionId !== incoming?.sessionId) {
    throw new SessionIdentityChangedError("Refresh device session changed");
  }
  const expected = tokenStorage.getUserId();
  if (expected === null) return;
  let refreshedUser: unknown;
  try {
    const payload = access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    refreshedUser = JSON.parse(atob(payload)).user_id;
  } catch {
    throw new SessionIdentityChangedError("Invalid refresh identity");
  }
  // Client consistency only; signature validation and authorization remain on
  // the server. A cookie changed in another tab must not silently switch users.
  if (String(refreshedUser) !== expected) throw new SessionIdentityChangedError("Refresh identity changed");
}

export type LoginPayload = {
  email: string;
  password: string;
};

export type TokenPair = {
  access: string;
};

export type MfaPendingResponse = {
  code: "mfa_required" | "mfa_enrollment_required";
  challenge_token: string;
  expires_at: string;
  method: "totp";
};

export type MfaEnrollment = {
  challenge_token: string;
  manual_key: string;
  otpauth_uri: string;
  issuer: string;
  account: string;
  expires_at: string;
};

export type MfaSessionResponse = TokenPair & {
  recovery_codes?: string[];
};

export type SocialProvider = "google" | "apple";

export type SocialLoginPayload = {
  provider: SocialProvider;
  idToken: string;
};

export type SocialLoginResponse = TokenPair & {
  created: boolean;
  provider: SocialProvider;
};

export type OwnerSignupPayload = {
  accepted_documents: string[];
  acceptance_method?: "checkboxes" | "signup_submit";
  email: string;
  password: string;
  full_name?: string;
  phone?: string;
  business_name: string;
  business_type: string;
  city?: string;
};

export type SignupOwnerResponse = TokenPair & {
  user: CurrentUser;
  business: Pick<Business, "id" | "name" | "slug">;
};

export type PasswordResetRequestPayload = {
  email: string;
  delivery_channel: "email" | "whatsapp" | "telegram" | "manual";
};

export type PasswordResetRequestResponse = {
  ok: boolean;
  message: string;
  uid?: string;
  token?: string;
  reset_path?: string;
  delivery_channel?: PasswordResetRequestPayload["delivery_channel"];
};

export type PasswordResetConfirmPayload = {
  uid: string;
  token: string;
  password: string;
};

export async function loginWithCredentials(payload: LoginPayload) {
  const generation = beginLogin();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<TokenPair | MfaPendingResponse>(`${baseURL}/api/auth/token/`, payload, await csrfCookieOptions(generation)));
  assertCurrentSession(generation);
  if (isMfaPendingResponse(data)) return data;
  tokenStorage.setAccess(data.access);
  tokenStorage.setEmail(payload.email);
  return data;
}

export async function loginWithSocial(payload: SocialLoginPayload) {
  const generation = beginLogin();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<SocialLoginResponse | MfaPendingResponse>(`${baseURL}/api/auth/social/`, {
    provider: payload.provider,
    id_token: payload.idToken,
  }, await csrfCookieOptions(generation)));
  assertCurrentSession(generation);
  if (isMfaPendingResponse(data)) return data;
  tokenStorage.setAccess(data.access);
  return data;
}

export async function signupOwner(payload: OwnerSignupPayload) {
  const generation = beginLogin();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<SignupOwnerResponse | MfaPendingResponse>(`${baseURL}/api/auth/signup/owner/`, payload, await csrfCookieOptions(generation)));
  assertCurrentSession(generation);
  if (isMfaPendingResponse(data)) return data;
  tokenStorage.setAccess(data.access);
  tokenStorage.setEmail(payload.email);
  return data;
}

export type GooglePending = {
  code: "google_signup_required" | "google_link_required";
  email: string;
  full_name: string;
  expires_in: number;
};
export type GoogleSignupPayload = Omit<OwnerSignupPayload, "email" | "password">;

export function isGooglePending(value: unknown): value is GooglePending {
  const code = (value as { code?: string } | null)?.code;
  return code === "google_signup_required" || code === "google_link_required";
}

const GOOGLE_FLOW_KEY = "platforma_google_flow_id";
function googleFlowSelection() {
  const flowId = sessionStorage.getItem(GOOGLE_FLOW_KEY);
  return flowId === null ? {} : { flow_id: flowId };
}

export async function startGoogleFlow() {
  const generation = tokenStorage.getGeneration();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<{ nonce: string; expires_in: number; flow_id: string }>(
    `${baseURL}/api/auth/google/start/`, { flow_scope: "tab" }, await csrfCookieOptions(generation),
  ));
  sessionStorage.setItem(GOOGLE_FLOW_KEY, data.flow_id);
  return data;
}

export async function getGoogleFlow() {
  const { data } = await axios.get<GooglePending>(`${baseURL}/api/auth/google/flow/`, { ...cookieRequestOptions, params: googleFlowSelection() });
  return data;
}

export async function verifyGoogle(idToken: string) {
  const generation = beginLogin();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<TokenPair | MfaPendingResponse | GooglePending>(
    `${baseURL}/api/auth/google/verify/`, { id_token: idToken, ...googleFlowSelection() }, await csrfCookieOptions(generation),
  ));
  assertCurrentSession(generation);
  if (!isGooglePending(data)) sessionStorage.removeItem(GOOGLE_FLOW_KEY);
  if (!isGooglePending(data) && !isMfaPendingResponse(data)) tokenStorage.setAccess(data.access);
  return data;
}

export async function signupGoogle(payload: GoogleSignupPayload) {
  const generation = beginLogin();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<TokenPair | MfaPendingResponse>(
    `${baseURL}/api/auth/google/signup/`, { ...payload, ...googleFlowSelection() }, await csrfCookieOptions(generation),
  ));
  assertCurrentSession(generation);
  sessionStorage.removeItem(GOOGLE_FLOW_KEY);
  if (!isMfaPendingResponse(data)) tokenStorage.setAccess(data.access);
  return data;
}

export async function linkGoogle(payload: { password: string; mfa_code?: string }) {
  const generation = tokenStorage.getGeneration();
  const { data } = await sessionCookieRequest(generation, async () => {
    const options = await csrfCookieOptions(generation);
    return axios.post<{ ok: boolean }>(`${baseURL}/api/auth/google/link/`, { ...payload, ...googleFlowSelection() }, {
      ...options, headers: { ...options.headers, Authorization: `Bearer ${tokenStorage.getAccess()}` },
    });
  });
  sessionStorage.removeItem(GOOGLE_FLOW_KEY);
  return data;
}

export async function requestPasswordReset(payload: PasswordResetRequestPayload) {
  const { data } = await axios.post<PasswordResetRequestResponse>(`${baseURL}/api/auth/password-reset/request/`, payload);
  return data;
}

export async function confirmPasswordReset(payload: PasswordResetConfirmPayload) {
  const generation = tokenStorage.getGeneration();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<{ ok: boolean }>(
    `${baseURL}/api/auth/password-reset/confirm/`,
    payload,
    await csrfCookieOptions(generation),
  ));
  return data;
}

let refreshSession: { generation: number; activity: boolean; promise: Promise<string> } | null = null;

export function refreshToken({ activity = false }: { activity?: boolean } = {}): Promise<string> {
  const generation = tokenStorage.getGeneration();
  if (refreshSession?.generation === generation) {
    if (activity && !refreshSession.activity) return refreshSession.promise.then(() => {
      assertCurrentSession(generation);
      return refreshToken({ activity: true });
    });
    return refreshSession.promise;
  }
  const originalAccess = tokenStorage.getAccess();
  const promise = sessionCookieRequest(generation, async () => {
    const pending = pendingRefreshOperation();
    if (pending) {
      const recovered = await performRefreshOperation(generation, pending);
      if (!activity || pending.activity) return recovered;
      assertCurrentSession(generation);
    }
    const current = tokenStorage.getAccess();
    // A sibling tab may have completed the same refresh while this one waited.
    if (!activity && current !== originalAccess && (readSessionIdentity(current)?.expiresAt || 0) > Date.now() + 60_000) {
      return { data: { access: current! } };
    }
    return performRefreshOperation(generation, { operation_id: crypto.randomUUID(), activity });
  }, false)
      .then(({ data }) => {
        assertCurrentSession(generation);
        assertSameRefreshUser(data.access, originalAccess);
        tokenStorage.setAccess(data.access);
        return data.access;
      })
      .finally(() => {
        if (refreshSession?.generation === generation) refreshSession = null;
      });
  refreshSession = { generation, activity, promise };
  return promise;
}

export async function clearRefreshCookie() {
  const generation = tokenStorage.getGeneration();
  await sessionCookieRequest(undefined, async () => {
    assertCurrentSession(generation);
    const pending = pendingRefreshOperation();
    await axios.post(`${baseURL}/api/auth/logout/`, pending || {}, await csrfCookieOptions(generation));
    assertCurrentSession(generation);
    if (pending) clearRefreshOperation(pending);
    // Invalidate queued refreshes before releasing the cookie-operation lock.
    tokenStorage.broadcastLogout();
    tokenStorage.clear();
  }, false);
}

export function isMfaPendingResponse(value: unknown): value is MfaPendingResponse {
  if (!value || typeof value !== "object") return false;
  const code = (value as { code?: string }).code;
  return code === "mfa_required" || code === "mfa_enrollment_required";
}

const pendingMfaEnrollmentRequests = new Map<string, Promise<MfaEnrollment>>();

export function startMfaEnrollment(challengeToken?: string) {
  if (challengeToken) {
    const pendingRequest = pendingMfaEnrollmentRequests.get(challengeToken);
    if (pendingRequest) return pendingRequest;
  }

  const request = axios.post<MfaEnrollment>(
    `${baseURL}/api/auth/mfa/enrollment/start/`,
    challengeToken ? { challenge_token: challengeToken } : {},
    { withCredentials: true, headers: tokenStorage.getAccess() ? { Authorization: `Bearer ${tokenStorage.getAccess()}` } : undefined },
  ).then(({ data }) => data);

  if (challengeToken) {
    pendingMfaEnrollmentRequests.set(challengeToken, request);
    void request.catch(() => pendingMfaEnrollmentRequests.delete(challengeToken));
  }
  return request;
}

export async function confirmMfaEnrollment(challengeToken: string, code: string) {
  const generation = tokenStorage.getGeneration();
  try {
    const { data } = await sessionCookieRequest(generation, async () => axios.post<MfaSessionResponse>(
      `${baseURL}/api/auth/mfa/enrollment/confirm/`,
      { challenge_token: challengeToken, code },
      await csrfCookieOptions(generation),
    ));
    assertCurrentSession(generation);
    tokenStorage.setAccess(data.access);
    return data;
  } finally {
    pendingMfaEnrollmentRequests.delete(challengeToken);
  }
}

export async function verifyMfaLogin(challengeToken: string, code: string) {
  const generation = tokenStorage.getGeneration();
  const { data } = await sessionCookieRequest(generation, async () => axios.post<MfaSessionResponse>(
    `${baseURL}/api/auth/mfa/verify/`,
    { challenge_token: challengeToken, code },
    await csrfCookieOptions(generation),
  ));
  assertCurrentSession(generation);
  tokenStorage.setAccess(data.access);
  return data;
}
