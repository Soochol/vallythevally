import { create } from "zustand";
import type { AccountProvider, AccountStatus, ExternalProvider, SyncStatus } from "../api/accountTypes";
import type { Role } from "../api/generated/contract/Role";
import { ApiRequestError } from "../api/http";
import { useServerClock } from "../api/serverClock";
import { RATE_LIMITED_TEXT } from "../lib/loginFailure";
import { normalizeProviderNickname } from "../persist/profile";
import { useAccountStore } from "../stores/account";
import { isPublicMode, usePublicMode } from "../api/serverMode";

export const SESSION_PATH = "/v1/session";
export const LOGOUT_PATH = "/v1/session/logout";
export const LOGOUT_OTHERS_PATH = "/v1/session/logout-others";
export const ACCOUNT_PATH = "/v1/account";
export const APP_LOGIN_FINISH_PATH = "/v1/app-login/finish";

export const loginStartPath = (provider: ExternalProvider): string => `/v1/session/${provider}/start`;

export const linkStartPath = (provider: ExternalProvider, offerId: string): string => `/v1/auth/${provider}/start?link=${encodeURIComponent(offerId)}`;

export interface AppLoginHandoff {
  readonly code: string;
  readonly verifier: string;
}

async function readFinishErrorMessage(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null && "message" in body && typeof body.message === "string" && body.message.trim() !== "") {
      return body.message.trim();
    }
  } catch {
    return "로그인을 마무리하지 못했습니다";
  }
  return "로그인을 마무리하지 못했습니다";
}

export async function finishAppLogin(handoff: AppLoginHandoff, fetcher: typeof fetch = fetch): Promise<void> {
  const res = await fetcher(APP_LOGIN_FINISH_PATH, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ code: handoff.code, verifier: handoff.verifier }),
  });
  if (res.ok || res.status === 303 || res.type === "opaqueredirect") return;
  throw new ApiRequestError("bad_request", await readFinishErrorMessage(res));
}

const NO_SYNC: SyncStatus = { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null };

export const isProvider = (value: unknown): value is AccountProvider => value === "google" || value === "naver" || value === "email";

const KNOWN_ROLES = ["operator", "catalog_editor"] as const satisfies readonly Role[];

const _allRolesListed: Exclude<Role, (typeof KNOWN_ROLES)[number]> extends never ? true : never = true;
void _allRolesListed;

const isRole = (value: unknown): value is Role => typeof value === "string" && (KNOWN_ROLES as readonly string[]).includes(value);

export function parseRoles(value: unknown): readonly Role[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<Role>();
  const roles: Role[] = [];
  for (const item of value) {
    if (isRole(item) && !seen.has(item)) {
      seen.add(item);
      roles.push(item);
    }
  }
  return roles;
}

interface SessionCapabilitiesStore {
  catalogEditor: boolean;
  roles: readonly Role[];
  accountId: string | null;
}

export const useSessionCapabilitiesStore = create<SessionCapabilitiesStore>()(() => ({
  catalogEditor: false,
  roles: [],
  accountId: null,
}));

export interface SessionProfile {
  readonly nickname: string | null;
  readonly chosenNickname: string | null;
  readonly email: string | null;
}

const NO_PROFILE: SessionProfile = { nickname: null, chosenNickname: null, email: null };

export const useSessionProfileStore = create<SessionProfile>()(() => NO_PROFILE);

interface LinkedProvidersStore {
  readonly providers: readonly AccountProvider[];
}

const NO_LINKED_PROVIDERS: LinkedProvidersStore = { providers: [] };

export const useLinkedProvidersStore = create<LinkedProvidersStore>()(() => NO_LINKED_PROVIDERS);

function parseLinkedProviders(value: unknown, signedInWith: AccountProvider): readonly AccountProvider[] {
  const providers = Array.isArray(value) ? value.filter(isProvider) : [];
  return providers.length > 0 ? providers : [signedInWith];
}

interface ParsedSession {
  readonly status: Extract<AccountStatus, { state: "signed_in" }>;
  readonly linkedProviders: readonly AccountProvider[];
  readonly catalogEditor: boolean;
  readonly roles: readonly Role[];
  readonly profile: SessionProfile;
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value.trim() || null : null);

function rateLimitMessage(body: unknown): string {
  if (typeof body !== "object" || body === null || !("message" in body)) return RATE_LIMITED_TEXT;
  return textOrNull((body as { message?: unknown }).message) ?? RATE_LIMITED_TEXT;
}

export function parseSessionView(body: unknown): ParsedSession | null {
  if (typeof body !== "object" || body === null) return null;
  const { provider, linkedProviders, createdAt, account, catalogEditor, roles, nickname, chosenNickname, email } = body as {
    provider?: unknown;
    linkedProviders?: unknown;
    createdAt?: unknown;
    account?: unknown;
    catalogEditor?: unknown;
    roles?: unknown;
    nickname?: unknown;
    chosenNickname?: unknown;
    email?: unknown;
  };
  if (!isProvider(provider) || typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;
  return {
    status: {
      state: "signed_in",
      provider,
      accountId: typeof account === "string" ? account : "",
      signedInAt: createdAt,
      sync: NO_SYNC,
    },
    linkedProviders: parseLinkedProviders(linkedProviders, provider),
    catalogEditor: catalogEditor === true,
    roles: parseRoles(roles),
    profile: {
      nickname: normalizeProviderNickname(typeof nickname === "string" ? nickname : null),
      chosenNickname: normalizeProviderNickname(typeof chosenNickname === "string" ? chosenNickname : null),
      email: textOrNull(email),
    },
  };
}

export function statusOfSession(body: unknown): AccountStatus | null {
  return parseSessionView(body)?.status ?? null;
}

function capabilitiesMatchAccount(
  publicMode: boolean,
  account: ReturnType<typeof useAccountStore.getState>["status"],
  caps: SessionCapabilitiesStore,
): boolean {
  if (!publicMode || account?.state !== "signed_in") return false;
  if (caps.accountId !== null && account.accountId !== "" && caps.accountId !== account.accountId) return false;
  return true;
}

export function useCatalogEditor(): boolean {
  const publicMode = usePublicMode();
  const account = useAccountStore((state) => state.status);
  const caps = useSessionCapabilitiesStore();
  return capabilitiesMatchAccount(publicMode, account, caps) && caps.catalogEditor;
}

export function useIsOperator(): boolean {
  const publicMode = usePublicMode();
  const account = useAccountStore((state) => state.status);
  const caps = useSessionCapabilitiesStore();
  return capabilitiesMatchAccount(publicMode, account, caps) && caps.roles.includes("operator");
}

export function isOperator(): boolean {
  const account = useAccountStore.getState().status;
  const caps = useSessionCapabilitiesStore.getState();
  return capabilitiesMatchAccount(isPublicMode(), account, caps) && caps.roles.includes("operator");
}

export async function readSession(fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<AccountStatus> {
  let res: Response;
  try {
    res = await fetcher(SESSION_PATH, { method: "GET", headers: { Accept: "application/json" }, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  useServerClock.getState().observe(res.headers.get("Date"), performance.now());
  if (res.status === 401) {
    useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
    useSessionProfileStore.setState(NO_PROFILE);
    useLinkedProvidersStore.setState(NO_LINKED_PROVIDERS);
    return { state: "signed_out" };
  }
  if (res.status === 429) {
    const body: unknown = await res.json().catch(() => null);
    const retryAt =
      typeof body === "object" && body !== null && "retryAt" in body && typeof body.retryAt === "number" && Number.isFinite(body.retryAt)
        ? body.retryAt
        : null;
    throw new ApiRequestError("internal", rateLimitMessage(body), { reason: "rate_limited", serverCode: "rate_limited", retryAt });
  }
  if (!res.ok) throw new ApiRequestError("internal", `로그인 상태를 읽지 못했습니다 (HTTP ${res.status})`);
  const parsed = parseSessionView(await res.json());
  if (parsed === null) throw new ApiRequestError("internal", "로그인 상태 응답이 올바르지 않습니다");
  useSessionCapabilitiesStore.setState({ catalogEditor: parsed.catalogEditor, roles: parsed.roles, accountId: parsed.status.accountId });
  useSessionProfileStore.setState(parsed.profile);
  useLinkedProvidersStore.setState({ providers: parsed.linkedProviders });
  return parsed.status;
}
