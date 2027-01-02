import { OrderRefused } from "../../orders/orders";
import { EmptyState } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";

export const TODAY_ONLY_TEXT = "이 계좌의 체결 내역은 오늘 것만 볼 수 있습니다";
export const BACK_TO_TODAY_TEXT = "오늘로 돌아가기";
export const PAST_UNAVAILABLE_DETAIL_TEXT = "받지 못한 지난 날은 목록과 합계에 들어 있지 않습니다";
export const pastLimitText = (day: string): string => `${day.replaceAll("-", ".")}보다 앞선 체결은 받을 수 없습니다`;
export const NO_KEYS_TITLE = "증권사 키를 등록하면 매매 복기를 볼 수 있습니다";
export const NO_KEYS_DESCRIPTION = "체결 내역은 내 PC에서만 조회·분석하며, 메모와 태그는 계정에 보관됩니다.";
export const PUBLIC_HISTORY_ERROR_TEXT = "지금 체결 내역을 받지 못합니다. 잠시 뒤 다시 시도하세요";
export const FORENSICS_NO_DATA_TEXT = "이 날의 시세 자료가 없어 분석을 보여 줄 수 없습니다";

export const isTodayOnlyError = (error: unknown): boolean => error instanceof OrderRefused && error.error.code === "unsupported";

interface Props {
  readonly onToday: () => void;
}

export function TodayOnlyNotice({ onToday }: Props) {
  return (
    <div className="jrn-state-wrap" data-testid="journal-today-only">
      <EmptyState title={TODAY_ONLY_TEXT}>
        <button type="button" className="btn-secondary" onClick={onToday}>
          {BACK_TO_TODAY_TEXT}
        </button>
      </EmptyState>
    </div>
  );
}

export function PastUnavailableNotice({ before }: { readonly before: string }) {
  return (
    <p className="jrn-past-unavailable" role="status" data-testid="journal-past-unavailable">
      <b>{pastLimitText(before)}</b>
      <span>{PAST_UNAVAILABLE_DETAIL_TEXT}</span>
    </p>
  );
}

export function PublicNoKeyNotice({ onDemo }: { readonly onDemo?: () => void }) {
  return (
    <div className="jrn-state-wrap" data-testid="journal-no-keys">
      <EmptyState title={NO_KEYS_TITLE}>
        <p>{NO_KEYS_DESCRIPTION}</p>
        {onDemo !== undefined && (
          <div className="jrn-empty-actions">
            <button type="button" className="jrn-route-btn jrn-route-primary" data-testid="journal-enable-demo" onClick={onDemo}>예시로 보기</button>
            <button type="button" className="jrn-route-btn" onClick={() => openSystemSettings("kiwoom")}>키 등록</button>
          </div>
        )}
      </EmptyState>
    </div>
  );
}
