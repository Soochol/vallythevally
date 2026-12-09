import { readableFailure } from "../features/overlay/readableFailure";
import type { ApiErrorBody } from "./generated/ApiErrorBody";
import type { ScreenerStatus } from "./generated/ScreenerStatus";

function readableErrorBody(error: ApiErrorBody): ApiErrorBody {
  return { ...error, message: readableFailure(error.message) };
}

export function withReadableUpdateError(status: ScreenerStatus): ScreenerStatus {
  const { update } = status;
  if (!update?.error) return status;
  return { ...status, update: { ...update, error: readableErrorBody(update.error) } };
}

interface FailedPart {
  status: "failed";
  error: ApiErrorBody;
}

function isFailedPart(value: object): value is FailedPart {
  const { status, error } = value as { status?: unknown; error?: { message?: unknown } | null };
  return status === "failed" && typeof error?.message === "string";
}

export function withReadableFailedParts<T>(parsed: T): T {
  if (typeof parsed !== "object" || parsed === null) return parsed;
  if (isFailedPart(parsed)) parsed.error = readableErrorBody(parsed.error);
  else Object.values(parsed).forEach(withReadableFailedParts);
  return parsed;
}
