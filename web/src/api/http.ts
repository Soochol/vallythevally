import { isPublicMode } from "./serverMode";
import { RetryHold } from "./retryHold";
import { readableFailure } from "./readableFailure";
import { useOutageStore } from "./outage/outageStore";
import { noteSourceHealth, SOURCE_HEALTH_HEADER } from "./outage/sourceHealth";
import { isUpstreamMaintenance, isUpstreamPath, isVendorFailure, neutralFailureMessage, serverSecondsNow } from "./outage/upstreamOutage";
import { serverNow, useServerClock } from "./serverClock";
import type { ApiErrorCode } from "./generated/ApiErrorCode";
import type { ApiErrorReason } from "./generated/ApiErrorReason";
import type { UnixSeconds } from "./generated/UnixSeconds";
import { toward } from "../lib/josa";

const API_ERROR_CODES = [
  "bad_request",
  "not_found",
  "unknown_symbol",
  "kiwoom_unavailable",
  "kiwoom_auth_failed",
  "conflict",
  "payload_too_large",
  "stale_revision",
  "stale_client",
  "screener_not_ready",
  "method_not_allowed",
  "forbidden",
  "collector_unavailable",
  "signed_out",
  "not_prepared",
  "rate_limited",
  "internal",
] as const satisfies readonly ApiErrorCode[];

// 계약에 코드가 늘면 여기서 타입 오류가 난다.
const _allCodesListed: Exclude<ApiErrorCode, (typeof API_ERROR_CODES)[number]> extends never ? true : never = true;
void _allCodesListed;

const API_ERROR_REASONS = [
  "rate_limited",
  "kiwoom_unreachable",
  "kiwoom_timeout",
  "kiwoom_error",
  "token_invalid",
  "auth_blocked",
  "auth_indeterminate",
  "issue_interval",
  "token_file",
  "symbol_mismatch",
  "invalid_request",
  "business_rejected",
  "unsupported",
  "unknown_failure",
  "protocol",
  "upstream_maintenance",
  "symbol_list_loading",
  "missing_day",
  "updating",
  "data_changed",
  "refetch_started",
  "refetch_in_progress",
  "refetch_required",
  "stale_data",
  "not_connected",
  "orders_off",
  "account_changed",
  "unsupported_by_source",
  "minute_unavailable",
  "writer_elsewhere",
  "not_configured",
  "account_read_limit",
] as const satisfies readonly ApiErrorReason[];

const _allReasonsListed: Exclude<ApiErrorReason, (typeof API_ERROR_REASONS)[number]> extends never ? true : never = true;
void _allReasonsListed;

const MOCK_UNSUPPORTED_TEXT = "모의투자에서 지원하지 않는 기능입니다";

export interface Resume {
  reason: ApiErrorReason | null;
  retryAt: UnixSeconds | null;
  manualActionRequired: boolean;
  serverCode?: string | null;
  serverMessage?: string | null;
}

/** 서버의 ApiError, 또는 서버에 닿지 못한 경우("network"). */
export class ApiRequestError extends Error implements Resume {
  readonly reason: ApiErrorReason | null;
  readonly retryAt: UnixSeconds | null;
  readonly manualActionRequired: boolean;
  readonly serverCode: string | null;
  readonly serverMessage: string | null;

  constructor(
    readonly code: ApiErrorCode | "network",
    message: string,
    resume: Partial<Resume> = {},
  ) {
    super(readableFailure(message));
    this.name = "ApiRequestError";
    this.reason = resume.reason ?? null;
    this.retryAt = resume.retryAt ?? null;
    this.manualActionRequired = resume.manualActionRequired ?? false;
    this.serverCode = resume.serverCode ?? null;
    this.serverMessage = resume.serverMessage ?? null;
  }
}

function isApiErrorCode(x: unknown): x is ApiErrorCode {
  return typeof x === "string" && (API_ERROR_CODES as readonly string[]).includes(x);
}

function isApiErrorReason(x: unknown): x is ApiErrorReason {
  return typeof x === "string" && (API_ERROR_REASONS as readonly string[]).includes(x);
}

function readReason(code: ApiErrorCode, reason: unknown): ApiErrorReason | null {
  if (isApiErrorReason(reason)) return reason;
  return code === "kiwoom_unavailable" && typeof reason === "string" ? "kiwoom_error" : null;
}

function readResume(err: { reason?: unknown; retryAt?: unknown; manualActionRequired?: unknown }, code: ApiErrorCode): Resume {
  return {
    reason: readReason(code, err.reason),
    retryAt: typeof err.retryAt === "number" && Number.isFinite(err.retryAt) ? err.retryAt : null,
    manualActionRequired: err.manualActionRequired === true,
  };
}

function shownError(code: ApiErrorCode, serverMessage: string, resume: Resume): ApiRequestError {
  const failure = { code, reason: resume.reason, retryAt: null, manualActionRequired: resume.manualActionRequired };
  return isVendorFailure(failure, serverMessage) ? new ApiRequestError(code, neutralFailureMessage(failure, serverMessage), { ...resume, serverMessage }) : new ApiRequestError(code, serverMessage, resume);
}

async function parseError(res: Response): Promise<ApiRequestError> {
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null && "error" in body) {
      const err = (body as { error: unknown }).error;
      if (typeof err === "object" && err !== null) {
        const fields = err as { code?: unknown; message?: unknown; reason?: unknown; retryAt?: unknown; manualActionRequired?: unknown };
        const { code, message } = fields;
        if (isApiErrorCode(code) && typeof message === "string") {
          const resume = readResume(fields, code);
          if (resume.reason === "unsupported" && session.isMockEnvironment()) return new ApiRequestError(code, MOCK_UNSUPPORTED_TEXT, resume);
          return shownError(code, message, resume);
        }
      }
    }
    if ((isPublicMode() || res.status === 429) && typeof body === "object" && body !== null && "code" in body && typeof (body as { code: unknown }).code === "string") {
      const { code, message, retryAt } = body as { code: string; message?: unknown; retryAt?: unknown };
      return flatError(res.status, code, typeof message === "string" ? message : `요청이 ${toward(String(res.status))} 끝났습니다`, retryAt);
    }
  } catch {
    // 본문이 JSON이 아니다. 아래 문장으로 대신한다.
  }
  if (res.status === 401 && isPublicMode()) return new ApiRequestError("signed_out", "로그인이 필요합니다");
  const fallbackMessage = `서버 응답을 읽지 못했습니다 (HTTP ${res.status})`;
  if (res.status === 429) return new ApiRequestError("internal", fallbackMessage, { reason: "rate_limited" });
  if (res.status === 503) return new ApiRequestError("collector_unavailable", fallbackMessage);
  return new ApiRequestError("internal", fallbackMessage);
}

const FLAT_STATUS_CODES: Readonly<Record<number, ApiErrorCode>> = { 400: "bad_request", 401: "signed_out", 403: "forbidden", 404: "not_found", 405: "method_not_allowed", 409: "conflict", 413: "payload_too_large", 415: "bad_request", 503: "collector_unavailable" };

function flatError(status: number, serverCode: string, message: string, retryAt: unknown): ApiRequestError {
  const resume = { reason: null, retryAt: typeof retryAt === "number" && Number.isFinite(retryAt) ? retryAt : null, manualActionRequired: false, serverCode };
  if (status === 404 && serverCode === "not_prepared") return shownError("not_prepared", message, resume);
  if (status === 429) return shownError("internal", message, { ...resume, reason: "rate_limited" });
  if (status === 401 && serverCode !== "unauthorized") return shownError("forbidden", message, resume);
  return shownError(FLAT_STATUS_CODES[status] ?? "internal", message, resume);
}

export async function responseError(res: Response): Promise<ApiRequestError> {
  const error = await parseError(res);
  if (error.code === "signed_out") session.signedOut();
  return error;
}

/** GET 하나. 실패하면 ApiRequestError를 던진다. 중단(AbortError)은 그대로 던진다. */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await (await request(path, { method: "GET", signal })).json()) as T;
}

export function putJson<T>(path: string, body: unknown, opts: SendOptions = {}): Promise<T> {
  return sendJson<T>("PUT", path, JSON.stringify(body), opts);
}

export async function deleteJson(path: string, opts: SendOptions = {}): Promise<void> {
  await request(path, {
    method: "DELETE",
    signal: opts.signal,
    keepalive: opts.keepalive,
    headers: { "Content-Type": "application/json", ...opts.headers },
  });
}

export interface SendOptions {
  signal?: AbortSignal;
  keepalive?: boolean;
  headers?: Record<string, string>;
}

export async function sendJson<T>(method: "PUT" | "POST" | "DELETE", path: string, json: string, opts: SendOptions = {}): Promise<T> {
  const res = await request(path, {
    method,
    body: json,
    signal: opts.signal,
    keepalive: opts.keepalive,
    headers: { "Content-Type": "application/json", ...opts.headers },
  });
  return (await res.json()) as T;
}

export function postStream(path: string, json: string, opts: SendOptions = {}): Promise<Response> {
  return request(path, { method: "POST", body: json, signal: opts.signal, headers: { "Content-Type": "application/json", ...opts.headers } });
}

export async function sendNoContent(method: "PUT" | "POST" | "DELETE", path: string, json: string, opts: SendOptions = {}): Promise<void> {
  await request(path, { method, body: json, signal: opts.signal, headers: { "Content-Type": "application/json", ...opts.headers } });
}

export async function postBlob<T>(path: string, body: Blob): Promise<T> {
  const res = await request(path, { method: "POST", body, headers: { "Content-Type": body.type } });
  return (await res.json()) as T;
}

export interface MarketRoute {
  tryFetch(method: string, path: string, signal?: AbortSignal): Promise<Response | null>;
}

export interface DocumentRoute {
  handles(method: string, path: string): boolean;
  handle(path: string, init: RequestInit): Promise<Response>;
}

export interface ApiSessionHooks {
  readonly isMockEnvironment: () => boolean;
  readonly signedOut: () => void;
  readonly brokerStopped: (message: string) => void;
  readonly brokerNotice: (message: string) => void;
  readonly brokerAnswered: () => void;
  readonly documents: DocumentRoute | null;
  readonly accountFetch: typeof fetch;
}

const NO_SESSION: ApiSessionHooks = {
  isMockEnvironment: () => false,
  signedOut: () => {},
  brokerStopped: () => {},
  brokerNotice: () => {},
  brokerAnswered: () => {},
  documents: null,
  accountFetch: (input, init) => fetch(input, init),
};

let session: ApiSessionHooks = NO_SESSION;
let directMarket: MarketRoute | null = null;

export function installDirectMarketRoute(route: MarketRoute | null): void {
  directMarket = route;
}

export function installApiSession(hooks: ApiSessionHooks): void {
  session = hooks;
}

export function resetApiSession(): void {
  session = NO_SESSION;
}

export const sessionFetch: typeof fetch = (input, init) => session.accountFetch(input, init);

const retryHold = new RetryHold<ApiRequestError>(() => serverNow(useServerClock.getState().serverTimeOrigin));

async function request(path: string, init: RequestInit): Promise<Response> {
  const method = init.method ?? "GET";
  if (directMarket !== null && method === "GET") {
    if (init.signal?.aborted) throw init.signal.reason ?? new DOMException("Aborted", "AbortError");
    let directResponse: Response | null = null;
    try {
      directResponse = await directMarket.tryFetch(method, path, init.signal ?? undefined);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      directResponse = null;
    }
    if (init.signal?.aborted) throw init.signal.reason ?? new DOMException("Aborted", "AbortError");
    if (directResponse !== null) {
      session.brokerAnswered();
      if (isUpstreamPath(path, method)) useOutageStore.getState().noteServed();
      return directResponse;
    }
  }
  const holdKey = isPublicMode() ? RetryHold.keyOf(method, path) : null;
  const held = holdKey === null ? null : retryHold.heldError(holdKey);
  if (held) throw held;
  let res: Response;
  try {
    const documents = isPublicMode() ? session.documents : null;
    const send = isPublicMode() && method !== "GET" && path.startsWith("/v1/") ? session.accountFetch : fetch;
    res = documents !== null && documents.handles(method, path)
      ? await documents.handle(path, init)
      : await send(path, { ...init, headers: { Accept: "application/json", ...init.headers } });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  useServerClock.getState().observe(res.headers.get("Date"), performance.now());
  noteSourceHealth(res.headers.get(SOURCE_HEALTH_HEADER));
  if (!res.ok) {
    const error = await parseError(res);
    if (holdKey !== null) retryHold.note(holdKey, res.status, error);
    if (error.code === "signed_out") session.signedOut();
    if (error.manualActionRequired) session.brokerStopped(error.message);
    if (error.reason === "kiwoom_timeout") session.brokerNotice(error.message);
    if (isUpstreamMaintenance(error)) useOutageStore.getState().reportOutage(serverSecondsNow(), error.retryAt);
    throw error;
  }
  session.brokerAnswered();
  if (isUpstreamPath(path, method)) useOutageStore.getState().noteServed();
  return res;
}
