import type { OpsBoardKind } from "../../api/generated/contract/OpsBoardKind";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import { AGE_WARN_SECS, ageSeconds, boardAgeDisplay, boardKindLabel, boardWarnThreshold, formatAgeSeconds, isAgeWarn, UNKNOWN_LABEL } from "./statusModel";

export interface FreshnessRow {
  readonly id: OpsBoardKind | "upstream" | "screenerCopy" | "sharedData";
  readonly label: string;
  readonly asOf: number | null;
  readonly ageText: string;
  readonly ratio: number | null;
  readonly late: boolean;
}

const unknownRow = (id: FreshnessRow["id"], label: string): FreshnessRow => ({ id, label, asOf: null, ageText: UNKNOWN_LABEL, ratio: null, late: false });

function agedRow(id: FreshnessRow["id"], label: string, asOf: number | null, now: number, thresholdSecs: number): FreshnessRow {
  const secs = ageSeconds(now, asOf);
  if (secs === null) return unknownRow(id, label);
  return { id, label, asOf, ageText: formatAgeSeconds(secs), ratio: secs / thresholdSecs, late: isAgeWarn(secs, thresholdSecs) };
}

function boardRows({ sharedData, generatedAt }: OpsStatus): readonly FreshnessRow[] {
  if (sharedData.state === "unknown") return [unknownRow("sharedData", "공용 자료")];
  return sharedData.value.map((board) => {
    const label = boardKindLabel(board.kind);
    const secs = ageSeconds(generatedAt, board.asOf);
    if (secs === null) return unknownRow(board.kind, label);
    const threshold = boardWarnThreshold(board.kind);
    const judged = board.tradingSecsSince ?? secs;
    return { id: board.kind, label, asOf: board.asOf, ageText: boardAgeDisplay(board, generatedAt).text, ratio: judged / threshold, late: isAgeWarn(judged, threshold) };
  });
}

export function freshnessRows(status: OpsStatus): readonly FreshnessRow[] {
  const { generatedAt, upstream, screenerCopy } = status;
  const rows = [
    agedRow("upstream", "시세 원천 확인", upstream.state === "known" ? upstream.value.observedAt : null, generatedAt, AGE_WARN_SECS.upstream),
    ...boardRows(status),
    agedRow("screenerCopy", "스크리너 사본", screenerCopy.state === "known" ? screenerCopy.value.modifiedAt : null, generatedAt, AGE_WARN_SECS.screenerCopy),
  ];
  return rows.toSorted((a, b) => Number(b.late) - Number(a.late));
}
