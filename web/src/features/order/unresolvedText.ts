import { ORDER_NO_MAX_LENGTH } from "../../api/generated/orderNoLimit";
import { FORBIDDEN_PUBLIC_COPY } from "../../lib/publicCopy";
import { ORDER_UNSENT_TEXT } from "../../vault/engine/orderView";

export { ORDER_UNSENT_TEXT };

export const UNRESOLVED_BAND_TEXT = "결과를 확인하는 주문이 있어 새 주문을 잠시 막았습니다. 취소는 할 수 있습니다";
export const UNRESOLVED_CHECKING_TEXT = "결과 확인 중";
export const UNRESOLVED_NOT_PLACED_TEXT = "주문되지 않음";
export const UNRESOLVED_MANUAL_TEXT = "결과를 확인하지 못했습니다. 미체결·체결 내역을 보고 정해 주세요";
export const UNRESOLVED_OUTSIDE_TEXT = "다른 기기에서 낸 주문입니다. 증권사 앱에서 접수 여부를 확인한 뒤 눌러 주세요.";
export const UNRESOLVED_CONFIRM_OUTSIDE = "확인했어요";
export const AMEND_CANCEL_UNKNOWN_TEXT = "정정·취소 결과를 확인하지 못했습니다. 미체결 목록을 다시 불러왔습니다.";
export const UNRESOLVED_BY_USER_TEXT = "사용자가 확정함";
export const UNRESOLVED_CONFIRM_PLACED = "주문됨으로 확정";
export const UNRESOLVED_CONFIRM_ABSENT = "주문 안 됨으로 확정";
export const UNRESOLVED_CONFIRM_AGAIN = "한 번 더 눌러 확정";
export const UNRESOLVED_PICK_TEXT = "주문번호를 고르세요";
export const UNRESOLVED_NO_CANDIDATE_TEXT = "후보가 없습니다. 주문번호를 직접 입력하세요";
export const UNRESOLVED_CANDIDATES_FAILED_TEXT = "주문 후보를 불러오지 못했습니다. 다시 시도해 주세요.";
export const UNRESOLVED_RETRY = "다시 시도";
export const UNRESOLVED_ORDER_NO_LABEL = "주문번호";
export const UNRESOLVED_SUBMIT = "확정";
export const UNRESOLVED_FAILED_TEXT = "확정을 기록하지 못했습니다. 잠시 뒤 다시 눌러 주세요.";
export const UNRESOLVED_ACKNOWLEDGED_TEXT = "확인함";
export const UNRESOLVED_PLACED_TEXT = "주문됨";
export const UNRESOLVED_RECORDING_TEXT = "주문은 접수되었습니다. 기록을 마치는 중입니다.";
export const UNRESOLVED_DISMISS = "닫기";
export const UNRESOLVED_ABSENT_ARM_MS = 2_000;
export const UNRESOLVED_FORBIDDEN_WORDS = FORBIDDEN_PUBLIC_COPY;

export const UNRESOLVED_TEXTS: readonly string[] = [
  UNRESOLVED_BAND_TEXT,
  UNRESOLVED_CHECKING_TEXT,
  UNRESOLVED_NOT_PLACED_TEXT,
  UNRESOLVED_MANUAL_TEXT,
  UNRESOLVED_OUTSIDE_TEXT,
  UNRESOLVED_CONFIRM_OUTSIDE,
  AMEND_CANCEL_UNKNOWN_TEXT,
  UNRESOLVED_BY_USER_TEXT,
  UNRESOLVED_CONFIRM_PLACED,
  UNRESOLVED_CONFIRM_ABSENT,
  UNRESOLVED_CONFIRM_AGAIN,
  UNRESOLVED_PICK_TEXT,
  UNRESOLVED_NO_CANDIDATE_TEXT,
  UNRESOLVED_CANDIDATES_FAILED_TEXT,
  UNRESOLVED_RETRY,
  UNRESOLVED_ORDER_NO_LABEL,
  UNRESOLVED_SUBMIT,
  UNRESOLVED_FAILED_TEXT,
  UNRESOLVED_ACKNOWLEDGED_TEXT,
  UNRESOLVED_PLACED_TEXT,
  UNRESOLVED_RECORDING_TEXT,
  ORDER_UNSENT_TEXT,
  UNRESOLVED_DISMISS,
];

export const acceptedText = (orderNo: string): string => `주문됨 · ${orderNo}`;

export const ORDER_NO_PATTERN = new RegExp(`^[A-Za-z0-9_-]{1,${ORDER_NO_MAX_LENGTH}}$`);
