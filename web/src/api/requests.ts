import { deleteJson, getJson, responseError, sendJson, sendNoContent } from "./http";
export {
  fetchOpsRequestsSummary,
  type OpsRequestSummaryResponse,
  useOpsPendingRequestsCount,
} from "./opsRequestsSummary";

export type RequestKind = "feature" | "bug" | "other";
export type RequestStatus = "waiting" | "answered" | "done";
export type RequestMessageRole = "user" | "ops";
export type OpsRequestStatusAction = "done" | "reopen";
export type OpsRequestFilter = "todo" | "all";

export interface ScreenContext {
  readonly screen: string;
  readonly browser: string;
  readonly viewport: string;
  readonly appVersion: string;
}

export interface RequestImageItem {
  readonly id: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
}

export interface RequestMessageItem {
  readonly id: string;
  readonly authorRole: RequestMessageRole;
  readonly authorName: string;
  readonly body: string;
  readonly createdAtMs: number;
}

export interface RequestSummaryItem {
  readonly id: string;
  readonly kind: RequestKind;
  readonly status: RequestStatus;
  readonly firstLine: string;
  readonly authorName: string;
  readonly createdAtMs: number;
  readonly lastMessageAtMs: number;
  readonly lastMessageRole: RequestMessageRole;
  readonly hasUnreadReply: boolean;
  readonly closedAtMs: number | null;
}

export interface RequestDetailItem {
  readonly id: string;
  readonly kind: RequestKind;
  readonly status: RequestStatus;
  readonly firstLine: string;
  readonly authorName: string;
  readonly screenContext: ScreenContext | null;
  readonly images: readonly RequestImageItem[];
  readonly messages: readonly RequestMessageItem[];
  readonly createdAtMs: number;
  readonly lastMessageAtMs: number;
  readonly lastMessageRole: RequestMessageRole;
  readonly hasUnreadReply: boolean;
  readonly closedAtMs: number | null;
}

export interface MyRequestListResponse {
  readonly items: readonly RequestSummaryItem[];
  readonly unreadCount: number;
}

export interface OpsRequestListResponse {
  readonly items: readonly RequestSummaryItem[];
  readonly waitingCount: number;
  readonly totalCount: number;
}

export interface CreateRequestInput {
  readonly kind: RequestKind;
  readonly body: string;
  readonly imageIds?: readonly string[];
  readonly screenContext?: ScreenContext;
}

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export async function uploadRequestImage(file: File | Blob): Promise<RequestImageItem> {
  const mime = file.type;
  if (!ALLOWED_IMAGE_MIMES.has(mime)) {
    throw new Error("PNG, JPEG, WEBP 이미지만 올릴 수 있습니다");
  }
  const res = await fetch("/v1/requests/images", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": mime,
      Accept: "application/json",
    },
    body: file,
  });
  if (!res.ok) throw await responseError(res);
  return (await res.json()) as RequestImageItem;
}

export function fetchMyRequests(signal?: AbortSignal): Promise<MyRequestListResponse> {
  return getJson<MyRequestListResponse>("/v1/requests", signal);
}

export function createRequest(payload: CreateRequestInput): Promise<RequestDetailItem> {
  return sendJson<RequestDetailItem>("POST", "/v1/requests", JSON.stringify(payload));
}

export function fetchMyRequestDetail(id: string, signal?: AbortSignal): Promise<RequestDetailItem> {
  return getJson<RequestDetailItem>(`/v1/requests/${encodeURIComponent(id)}`, signal);
}

export function markRequestRead(id: string): Promise<void> {
  return sendNoContent("POST", `/v1/requests/${encodeURIComponent(id)}/read`, "{}");
}

export function createRequestMessage(id: string, body: string): Promise<RequestDetailItem> {
  return sendJson<RequestDetailItem>(
    "POST",
    `/v1/requests/${encodeURIComponent(id)}/messages`,
    JSON.stringify({ body }),
  );
}

export function deleteMyRequest(id: string): Promise<void> {
  return deleteJson(`/v1/requests/${encodeURIComponent(id)}`);
}

export function fetchOpsRequests(
  filter: OpsRequestFilter,
  signal?: AbortSignal,
): Promise<OpsRequestListResponse> {
  return getJson<OpsRequestListResponse>(
    `/v1/ops/requests?filter=${encodeURIComponent(filter)}`,
    signal,
  );
}

export function fetchOpsRequestDetail(id: string, signal?: AbortSignal): Promise<RequestDetailItem> {
  return getJson<RequestDetailItem>(`/v1/ops/requests/${encodeURIComponent(id)}`, signal);
}

export function createOpsRequestReply(id: string, body: string): Promise<RequestDetailItem> {
  return sendJson<RequestDetailItem>(
    "POST",
    `/v1/ops/requests/${encodeURIComponent(id)}/replies`,
    JSON.stringify({ body }),
  );
}

export function updateOpsRequestStatus(
  id: string,
  action: OpsRequestStatusAction,
): Promise<RequestDetailItem> {
  return sendJson<RequestDetailItem>(
    "POST",
    `/v1/ops/requests/${encodeURIComponent(id)}/status`,
    JSON.stringify({ action }),
  );
}
