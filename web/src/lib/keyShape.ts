import type { Broker } from "../api/generated/contract/Broker";
import { BROKER_GUIDE } from "./brokerGuides";

export type KeyShapeSeverity = "warning" | "error";

export type KeyShapeCode = "prefix_label" | "korean" | "whitespace_or_quote" | "too_short" | "same_as_app_key";

export interface KeyShapeIssue {
  readonly severity: KeyShapeSeverity;
  readonly code: KeyShapeCode;
  readonly message: string;
  readonly suggestedValue?: string;
}

export interface KeyPairShape {
  readonly appKey: KeyShapeIssue | null;
  readonly appSecret: KeyShapeIssue | null;
}

export interface TrimmedKeyInput {
  readonly value: string;
  readonly trimmed: boolean;
}

const PREFIX_LABEL = /^(?:app\s*key|secret\s*key|appkey|secretkey)\s*[:=]\s*/i;
const KOREAN_CHAR = /[ㄱ-ㅎㅏ-ㅣ가-힣]/;
const INVALID_INNER_CHAR = /[\s"'`]/;
const MIN_EXPECTED_LENGTH = 16;

export const KEY_TRIMMED_NOTICE = "앞뒤 공백을 지웠습니다";

export function trimKeyInput(raw: string): TrimmedKeyInput {
  const value = raw.trim();
  return { value, trimmed: value !== raw };
}

export function stripKeyPrefix(raw: string): string | null {
  const trimmed = raw.trim();
  if (!PREFIX_LABEL.test(trimmed)) return null;
  return trimmed.replace(PREFIX_LABEL, "").trim();
}

export function checkSingleKeyShape(raw: string): KeyShapeIssue | null {
  const value = raw.trim();
  if (value === "") return null;
  const stripped = stripKeyPrefix(value);
  if (stripped !== null) {
    return {
      severity: "warning",
      code: "prefix_label",
      message: "이름표(appkey: 등)가 함께 붙었습니다. 값만 남기세요",
      ...(stripped !== "" ? { suggestedValue: stripped } : {}),
    };
  }
  if (KOREAN_CHAR.test(value)) {
    return {
      severity: "error",
      code: "korean",
      message: "복사할 때 다른 글자가 섞였습니다",
    };
  }
  if (INVALID_INNER_CHAR.test(value)) {
    return {
      severity: "error",
      code: "whitespace_or_quote",
      message: "복사할 때 다른 글자가 섞였습니다",
    };
  }
  if (value.length < MIN_EXPECTED_LENGTH) {
    return {
      severity: "warning",
      code: "too_short",
      message: "일부만 복사됐을 수 있습니다",
    };
  }
  return null;
}

export function checkKeyPairShape(appKey: string, appSecret: string): KeyPairShape {
  const key = appKey.trim();
  const secret = appSecret.trim();
  const appKeyIssue = checkSingleKeyShape(key);
  let appSecretIssue = checkSingleKeyShape(secret);
  if (key !== "" && secret !== "" && key === secret) {
    appSecretIssue = {
      severity: "error",
      code: "same_as_app_key",
      message: "앱키와 시크릿을 같은 값으로 넣었습니다",
    };
  }
  return { appKey: appKeyIssue, appSecret: appSecretIssue };
}

export function defaultVaultKeyLabel(existingLabels: readonly string[], broker: Broker = "kiwoom"): string {
  const prefix = BROKER_GUIDE[broker].keyLabelPrefix;
  const used = new Set(existingLabels.map((label) => label.trim()));
  let index = 1;
  while (used.has(`${prefix} ${index}`)) index += 1;
  return `${prefix} ${index}`;
}
