export interface FillRequest {
  readonly days: number;
  readonly ask: () => void;
}

const SECONDS_PER_MINUTE = 60;

function waitText(days: number): string {
  return days < SECONDS_PER_MINUTE ? `약 ${Math.ceil(days / 10) * 10}초` : `약 ${Math.round(days / SECONDS_PER_MINUTE)}분`;
}

export function AllFillsButton({ request, className = "jrn-txt-btn" }: { readonly request: FillRequest; readonly className?: string }) {
  return (
    <button type="button" className={className} data-testid="journal-all-fills" onClick={request.ask}>
      {`체결 모두 받기 (${request.days}일, ${waitText(request.days)})`}
    </button>
  );
}

export function FillsNeeded() {
  return (
    <div className="jrn-detail-empty" data-testid="journal-fills-needed" role="status">
      시간대·매매 방식·규칙 분석은 체결을 모두 받으면 보입니다
    </div>
  );
}
