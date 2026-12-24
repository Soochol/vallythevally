import type { AccountProvider } from "../api/accountTypes";
import type { EmailLoginRequest } from "../api/generated/contract/EmailLoginRequest";
import type { EmailLoginSent } from "../api/generated/contract/EmailLoginSent";
import type { LoginLinkChoice } from "../api/generated/contract/LoginLinkChoice";
import type { LoginLinkOffer } from "../api/generated/contract/LoginLinkOffer";
import type { LoginProgress } from "../api/generated/contract/LoginProgress";
import { LOGIN_PATH, releaseLoginToken, safeReturnTo } from "../lib/loginLink";
import { isProvider } from "./session";

const LOGIN_METHODS_PATH = "/v1/login-methods";
const EMAIL_LOGIN_PATH = "/v1/email-login";
const EMAIL_CODE_PATH = "/v1/email-login/code";
const EMAIL_LINK_PATH = "/v1/email-login/link";
const THIS_DEVICE_PATH = "/v1/email-login/this-device";
const LINK_OFFER_PATH = "/v1/login-link";
const LINK_NEW_ACCOUNT_PATH = "/v1/login-link/new-account";
const LINK_EMAIL_PATH = "/v1/login-link/email";

const RESEND_COOLDOWN_MS = 30_000;

export interface PendingMail {
  readonly email: string;
  readonly expiresAtMs: number;
  readonly resendAtMs: number;
  readonly offerId: string | null;
}

export type MailFailure = "limited" | "mail_failed" | "disabled" | "invalid" | "gone" | "unreachable";

export type MailOutcome =
  | { readonly kind: "sent"; readonly pending: PendingMail }
  | { readonly kind: "failed"; readonly failure: MailFailure };

export type StayingProgress = Exclude<LoginProgress, { state: "signed_in" } | { state: "app_handoff" } | { state: "choose_link" }>;

function leaveWithoutToken(url: string): void {
  releaseLoginToken();
  window.location.assign(url);
}

export function applyLoginProgress(progress: LoginProgress, go: (url: string) => void = leaveWithoutToken): StayingProgress | null {
  switch (progress.state) {
    case "signed_in":
      go(safeReturnTo(progress.returnTo));
      return null;
    case "app_handoff":
      go(progress.location);
      return null;
    case "choose_link":
      go(LOGIN_PATH);
      return null;
    default:
      return progress;
  }
}

const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  credentials: "same-origin",
  headers: { "Content-Type": "application/json", Accept: "application/json" },
  body: JSON.stringify(body),
});

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

export async function fetchLoginMethods(): Promise<readonly AccountProvider[]> {
  const body = await readJson<{ methods?: unknown }>(await fetch(LOGIN_METHODS_PATH, { headers: { Accept: "application/json" } }));
  if (!Array.isArray(body.methods)) throw new Error("login methods");
  return body.methods.filter(isProvider);
}

const progressOf = async (path: string, body: unknown): Promise<LoginProgress> => readJson<LoginProgress>(await fetch(path, jsonPost(body)));

export const submitEmailCode = (code: string) => progressOf(EMAIL_CODE_PATH, { code });
export const followEmailLink = (token: string) => progressOf(EMAIL_LINK_PATH, { token });
export const loginOnThisDevice = (token: string) => progressOf(THIS_DEVICE_PATH, { token });
export const createSeparateAccount = (offerId: string) => progressOf(LINK_NEW_ACCOUNT_PATH, { id: offerId } satisfies LoginLinkChoice);

export async function readLoginLinkOffer(): Promise<LoginLinkOffer | null> {
  const response = await fetch(LINK_OFFER_PATH, { headers: { Accept: "application/json" } });
  if (response.status === 404) return null;
  return readJson<LoginLinkOffer>(response);
}

async function mailFailureOf(response: Response): Promise<MailFailure> {
  if (response.status === 429) return "limited";
  if (response.status === 503) return "mail_failed";
  if (response.status === 404) return "gone";
  if (response.status !== 400) return "unreachable";
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return body?.code === "provider_disabled" ? "disabled" : "invalid";
}

async function postForMail(path: string, body: unknown, { email, offerId }: Pick<PendingMail, "email" | "offerId">): Promise<MailOutcome> {
  try {
    const response = await fetch(path, jsonPost(body));
    if (!response.ok) return { kind: "failed", failure: await mailFailureOf(response) };
    const { expiresAt } = (await response.json()) as EmailLoginSent;
    const date = response.headers.get("Date");
    const sentAtMs = date === null ? Number.NaN : Date.parse(date);
    const receivedAtMs = Date.now();
    const lifetimeMs = expiresAt * 1000 - (Number.isNaN(sentAtMs) ? receivedAtMs : sentAtMs);
    return { kind: "sent", pending: { email, expiresAtMs: receivedAtMs + lifetimeMs, resendAtMs: receivedAtMs + RESEND_COOLDOWN_MS, offerId } };
  } catch {
    return { kind: "failed", failure: "unreachable" };
  }
}

export const requestEmailLogin = (request: EmailLoginRequest) => postForMail(EMAIL_LOGIN_PATH, request, { email: request.email, offerId: null });
export const requestLinkMail = (offer: Pick<LoginLinkOffer, "id" | "email">) => postForMail(LINK_EMAIL_PATH, { id: offer.id } satisfies LoginLinkChoice, { email: offer.email, offerId: offer.id });

const PENDING_KEY = "vv.email-login";

export function rememberPendingMail(pending: PendingMail): void {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    return;
  }
}

export function forgetPendingMail(): void {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    return;
  }
}

export function recallPendingMail(nowMs: number = Date.now()): PendingMail | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? "null") as Partial<PendingMail> | null;
    if (typeof stored?.email !== "string" || typeof stored.expiresAtMs !== "number" || typeof stored.resendAtMs !== "number" || stored.expiresAtMs <= nowMs) return null;
    if (stored.offerId !== null && typeof stored.offerId !== "string") return null;
    return { email: stored.email, expiresAtMs: stored.expiresAtMs, resendAtMs: stored.resendAtMs, offerId: stored.offerId };
  } catch {
    return null;
  }
}
