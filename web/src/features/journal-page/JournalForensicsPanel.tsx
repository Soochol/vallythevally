import type { DiagnosisTag } from "../../api/generated/DiagnosisTag";
import type { ExecutionForensic } from "../../api/generated/ExecutionForensic";
import { Badge } from "../ui/Badge";
import { formatPct } from "./journalEngine";
import { FORENSICS_NO_DATA_TEXT } from "./TodayOnlyNotice";

const DIAGNOSIS_LABEL: Readonly<Record<DiagnosisTag, string>> = {
  iceberg_support: "아이스버그 지지",
  whale_divergence: "대량 체결 괴리",
  spoof_chase_trap: "허수 추격 함정",
  early_stop_before_program: "프로그램 유입 전 조기 청산",
  neutral: "특이 징후 없음",
};

interface Props {
  readonly items: readonly ExecutionForensic[];
  readonly loading: boolean;
}

function formatMillionWon(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}백만원`;
}

export function JournalForensicsPanel({ items, loading }: Props) {
  if (items.length === 0) {
    if (!loading) return null;
    return (
      <section className="jrn-forensics" data-testid="journal-forensics-panel" aria-label="체결 포렌식">
        <div className="jrn-forensics-head">
          <h3 className="page-part-title">체결 포렌식</h3>
          <span className="jrn-mute">분석 계산 중</span>
        </div>
      </section>
    );
  }

  const collectedItems = items.filter((item) => item.collected);
  if (collectedItems.length === 0) {
    return (
      <section className="jrn-forensics" data-testid="journal-forensics-panel" aria-label="체결 포렌식">
        <div className="jrn-forensics-head">
          <h3 className="page-part-title">체결 포렌식</h3>
        </div>
        <p className="jrn-forensics-empty" data-testid="journal-forensics-missing">
          {FORENSICS_NO_DATA_TEXT}
        </p>
      </section>
    );
  }

  const primary = collectedItems.find((item) => item.side === "buy") ?? collectedItems[0]!;
  const badgeTone =
    primary.diagnosis === "iceberg_support"
      ? "up"
      : primary.diagnosis === "neutral"
        ? "neutral"
        : "down";

  return (
    <section className="jrn-forensics" data-testid="journal-forensics-panel" aria-label="체결 포렌식">
      <div className="jrn-forensics-head">
        <h3 className="page-part-title">체결 포렌식</h3>
        <Badge tone={badgeTone}>{DIAGNOSIS_LABEL[primary.diagnosis]}</Badge>
      </div>
      <dl className="jrn-d-stats jrn-forensics-stats">
        {primary.mfePct !== null && (
          <div>
            <dt>체결 후 최대 상승</dt>
            <dd className="jrn-up">{formatPct(primary.mfePct)}</dd>
          </div>
        )}
        {primary.maePct !== null && (
          <div>
            <dt>체결 후 최대 하락</dt>
            <dd className="jrn-dn">{formatPct(primary.maePct)}</dd>
          </div>
        )}
        {primary.slippageTicks !== null && (
          <div>
            <dt>슬리피지</dt>
            <dd>{`${primary.slippageTicks > 0 ? "+" : ""}${primary.slippageTicks}틱`}</dd>
          </div>
        )}
        {primary.preEntryCancelRatePct !== null && (
          <div>
            <dt>진입 전 취소율</dt>
            <dd>{`${primary.preEntryCancelRatePct.toFixed(1)}%`}</dd>
          </div>
        )}
        {primary.programDeltaMillionWon !== null && (
          <div>
            <dt>프로그램 순매수</dt>
            <dd>{formatMillionWon(primary.programDeltaMillionWon)}</dd>
          </div>
        )}
        {primary.whaleNetDeltaMillionWon !== null && (
          <div>
            <dt>대량 체결 순유입</dt>
            <dd>{formatMillionWon(primary.whaleNetDeltaMillionWon)}</dd>
          </div>
        )}
      </dl>
      {primary.summary !== "" && <p className="jrn-forensics-summary">{primary.summary}</p>}
    </section>
  );
}
