import { GatewayRefused } from "../../gateway/orders";
import { EmptyState } from "../overlay/State";

export const TODAY_ONLY_TEXT = "이 계좌의 체결 내역은 오늘 것만 볼 수 있습니다";
export const BACK_TO_TODAY_TEXT = "오늘로 돌아가기";

export const isTodayOnlyError = (error: unknown): boolean => error instanceof GatewayRefused && error.error.code === "unsupported";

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
