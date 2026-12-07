import { create } from "zustand";
import type { AccountProvider } from "../api/generated/AccountProvider";
import type { AccountStatus } from "../api/generated/AccountStatus";
import type { SyncStatus } from "../api/generated/SyncStatus";
import { ApiRequestError } from "../api/http";
import { RATE_LIMITED_TEXT } from "../features/account/loginFailure";
import { normalizeProviderNickname } from "../persist/profile";
import { useAccountStore } from "../stores/account";
import { usePublicMode } from "./serverMode";

export const SESSION_PATH = "/v1/session";
export const LOGOUT_PATH = "/v1/session/logout";
export const ACCOUNT_PATH = "/v1/account";
export const APP_LOGIN_FINISH_PATH = "/v1/app-login/finish";

export const loginStartPath = (provider: AccountProvider): string => `/v1/session/${provider}/start`;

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

const isProvider = (value: unknown): value is AccountProvider => value === "google" || value === "naver";

interface SessionCapabilitiesStore {
  catalogEditor: boolean;
  accountId: string | null;
}

export const useSessionCapabilitiesStore = create<SessionCapabilitiesStore>()(() => ({
  catalogEditor: false,
  accountId: null,
}));

export interface SessionProfile {
  readonly nickname: string | null;
  readonly email: string | null;
}

const NO_PROFILE: SessionProfile = { nickname: null, email: null };

export const useSessionProfileStore = create<SessionProfile>()(() => NO_PROFILE);

interface ParsedSession {
  readonly status: Extract<AccountStatus, { state: "signed_in" }>;
  readonly catalogEditor: boolean;
  readonly profile: SessionProfile;
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value.trim() || null : null);

function rateLimitMessage(body: unknown): string {
  if (typeof body !== "object" || body === null || !("message" in body)) return RATE_LIMITED_TEXT;
  return textOrNull((body as { message?: unknown }).message) ?? RATE_LIMITED_TEXT;
}

export function parseSessionView(body: unknown): ParsedSession | null {
  if (typeof body !== "object" || body === null) return null;
  const { provider, createdAt, account, catalogEditor, nickname, email } = body as {
    provider?: unknown;
    createdAt?: unknown;
    account?: unknown;
    catalogEditor?: unknown;
    nickname?: unknown;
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
    catalogEditor: catalogEditor === true,
    profile: {
      nickname: normalizeProviderNickname(typeof nickname === "string" ? nickname : null),
      email: textOrNull(email),
    },
  };
}

export function statusOfSession(body: unknown): AccountStatus | null {
  return parseSessionView(body)?.status ?? null;
}

export function useCatalogEditor(): boolean {
  const publicMode = usePublicMode();
  const account = useAccountStore((state) => state.status);
  const caps = useSessionCapabilitiesStore();
  if (!publicMode || account?.state !== "signed_in") return false;
  if (caps.accountId !== null && account.accountId !== "" && caps.accountId !== account.accountId) return false;
  return caps.catalogEditor;
}

export async function readSession(fetcher: typeof fetch = fetch): Promise<AccountStatus> {
  const res = await fetcher(SESSION_PATH, { method: "GET", headers: { Accept: "application/json" } });
  if (res.status === 401) {
    useSessionCapabilitiesStore.setState({ catalogEditor: false, accountId: null });
    useSessionProfileStore.setState(NO_PROFILE);
    return { state: "signed_out" };
  }
  if (res.status === 429) {
    const body: unknown = await res.json().catch(() => null);
    throw new ApiRequestError("internal", rateLimitMessage(body), { reason: "rate_limited", serverCode: "rate_limited" });
  }
  if (!res.ok) throw new ApiRequestError("internal", `로그인 상태를 읽지 못했습니다 (HTTP ${res.status})`);
  const parsed = parseSessionView(await res.json());
  if (parsed === null) throw new ApiRequestError("internal", "로그인 상태 응답이 올바르지 않습니다");
  useSessionCapabilitiesStore.setState({ catalogEditor: parsed.catalogEditor, accountId: parsed.status.accountId });
  useSessionProfileStore.setState(parsed.profile);
  return parsed.status;
}
