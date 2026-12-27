import { useEffect } from "react";
import type { CollectorStatus } from "../../api/generated/CollectorStatus";
import { useQueryClient } from "@tanstack/react-query";
import { isOpsDeniedError, useCollectorStatus } from "../../session/collectorApi";
import { usePublicMode } from "../../api/serverMode";
import { Skeleton, ErrorState } from "../overlay/State";
import { Notice } from "../ui/Notice";
import { BoardErrorBoundary } from "./BoardErrorBoundary";
import { CollectorStore } from "./CollectorStore";
import { dateText, phaseLabel } from "./labels";
import { Empty, Section } from "./parts";
import { Alerts, DaemonBand, Keys, Observation, Universe } from "./sections";

export function CollectorBoard({ onDenied }: { readonly onDenied?: () => void } = {}) {
  const queryClient = useQueryClient();
  const dropBoardData = () => queryClient.removeQueries({ queryKey: ["collector"], predicate: (q) => q.queryKey[1] !== "access" });
  return (
    <BoardErrorBoundary onRetry={dropBoardData}>
      <BoardContent onDenied={onDenied} />
    </BoardErrorBoundary>
  );
}

function BoardContent({ onDenied }: { readonly onDenied?: () => void }) {
  const publicMode = usePublicMode();
  const status = useCollectorStatus();
  const denied = publicMode && isOpsDeniedError(status.error);
  useEffect(() => {
    if (denied) onDenied?.();
  }, [denied, onDenied]);
  if (denied) return null;
  if (status.isPending) return <Skeleton label="시세 수신 현황판을 불러오는 중" />;
  if (status.isLoadingError) return <ErrorState message="시세 수신 현황을 불러오지 못했습니다" retry={() => void status.refetch()} />;
  const page = status.data;
  return (
    <div className="sys-stack">
      {status.isRefetchError && <Notice tone="warning" action={{ label: "다시 시도", onClick: () => void status.refetch() }}>최신 상태를 받지 못해 마지막으로 받은 상태를 보입니다</Notice>}
      <DaemonBand page={page} />
      {page.status === null ? <Empty>감독 데몬에서 받은 상태가 아직 없습니다.</Empty> : <Today status={page.status} />}
      {page.status && <Keys status={page.status} />}
      {page.status && <Universe changes={page.status.universe_changes} alerts={page.status.alerts} />}
      {page.status && <Observation day={page.status.observation_day} />}
      {page.status && <Alerts alerts={page.status.alerts} />}
      <CollectorStore onDenied={onDenied} />
    </div>
  );
}

function Today({ status }: { status: CollectorStatus }) {
  const t = status.today;
  const problems = new Set(["등록 실패", "끊김"]);
  const tiles: readonly (readonly [string, number, string])[] = [
    ["계획 종목", t.planned_stocks, "종목"],
    ["받는 중", t.receiving_stocks, "종목"],
    ["등록 실패", t.register_failed_batches, "묶음"],
    ["끊김", t.disconnected_stocks, "종목"],
    ["인계됨", t.handed_off_stocks, "종목"],
    ["제외", t.excluded_stocks, "종목"],
  ];
  return (
    <Section id="collector-today" title="오늘의 요약" note={`${dateText(status.date)} · ${phaseLabel(status.phase)}`}>
      <dl className="collector-tiles grid grid-cols-3 gap-[var(--sys-card-gap,var(--size-12))] max-md:grid-cols-2">
        {tiles.map(([label, value, unit]) => (
          <div key={label} data-warn={problems.has(label) && value > 0} className="collector-tile flex flex-col gap-0.5 rounded-m border border-line px-[var(--sys-card-gap,var(--size-12))] py-[var(--sys-tile-py,var(--size-8))]">
            <dt className="text-s text-text-2">{label}</dt>
            <dd className="text-xl font-semibold">{value.toLocaleString("ko-KR")}<span className="ml-1 text-s font-normal text-text-2">{unit}</span></dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
