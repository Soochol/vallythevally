import type { ReactNode } from "react";
import type { CollectorCoverage } from "../../api/generated/CollectorCoverage";
import type { CollectorDisk } from "../../api/generated/CollectorDisk";
import type { CollectorStatus } from "../../api/generated/CollectorStatus";
import type { CollectorStatusPage } from "../../api/generated/CollectorStatusPage";
import { useQueryClient } from "@tanstack/react-query";
import type { useCollectorCoverage, useCollectorDisk, useCollectorStatus } from "../../session/collectorApi";
import { BoardErrorBoundary } from "../collector-board/BoardErrorBoundary";
import { sizesByDate } from "../collector-board/CollectorStore";
import { bytesText, coverageRatio, dateText, dayStateOf, phaseLabel } from "../collector-board/labels";
import { Cell, Empty, Section, Status, Table } from "../collector-board/parts";
import { Alerts, DaemonBand, Keys, Observation, Universe } from "../collector-board/sections";
import { ErrorState, Skeleton } from "../overlay/State";
import { Notice } from "../ui/Notice";
import { collectorTopics, type CollectorTopicId, diskUse } from "./collectorTopics";
import { FeedLagSection, KeyLagTable } from "./FeedLagSection";
import { Meter } from "./LimitRow";
import { formatCount, UNKNOWN_LABEL } from "./statusModel";
import { TopicSplit } from "./TopicSplit";

interface Queries {
  readonly status: ReturnType<typeof useCollectorStatus>;
  readonly coverage: ReturnType<typeof useCollectorCoverage>;
  readonly disk: ReturnType<typeof useCollectorDisk>;
}

function Receiving({ status }: { readonly status: CollectorStatus }) {
  const { today } = status;
  const counts = [
    ["끊김", `${formatCount(today.disconnected_stocks)}종목`, today.disconnected_stocks > 0],
    ["등록 실패", `${formatCount(today.register_failed_batches)}묶음`, today.register_failed_batches > 0],
    ["인계됨", `${formatCount(today.handed_off_stocks)}종목`, false],
    ["제외", `${formatCount(today.excluded_stocks)}종목`, false],
  ] as const;
  return (
    <Section id="collector-receiving" title="받는 중" note={`${dateText(status.date)} · ${phaseLabel(status.phase)}`}>
      <p className="ops-big num">
        {formatCount(today.receiving_stocks)}
        <small>/ 계획 {formatCount(today.planned_stocks)}종목</small>
      </p>
      <Meter ratio={today.planned_stocks === 0 ? 0 : today.receiving_stocks / today.planned_stocks} hot={false} />
      <dl className="ops-counts">
        {counts.map(([label, value, warn]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="num" data-warn={warn ? "true" : "false"}>{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function Now({ page }: { readonly page: CollectorStatusPage | undefined }) {
  if (page === undefined) return <Empty>{UNKNOWN_LABEL}</Empty>;
  const { status } = page;
  return (
    <>
      <DaemonBand page={page} />
      {status === null ? (
        <Empty>감독 데몬에서 받은 상태가 아직 없습니다.</Empty>
      ) : (
        <>
          <Receiving status={status} />
          <Alerts alerts={status.alerts} />
          <Keys status={status} />
        </>
      )}
    </>
  );
}

function Days({ coverage, disk }: { readonly coverage: Queries["coverage"]; readonly disk: Queries["disk"] }) {
  const days: CollectorCoverage["days"] | undefined = coverage.data?.days;
  const sizes = disk.data === undefined ? undefined : sizesByDate(disk.data);
  const dates = [...new Set([...(days ?? []), ...(sizes ?? [])].map((entry) => entry.date))].sort((a, b) => b - a);
  const bytes = (value: number | null | undefined) => (sizes === undefined ? UNKNOWN_LABEL : value === null || value === undefined ? "—" : bytesText(value));
  return (
    <Section id="collector-coverage" title="날짜별 자료" note="최근 날짜부터">
      {coverage.isLoadingError && (
        <Notice tone="warning" action={{ label: "다시 시도", onClick: () => void coverage.refetch() }}>커버리지를 받지 못했습니다. 감독 데몬이 응답해야 읽을 수 있습니다</Notice>
      )}
      {disk.isLoadingError && (
        <Notice tone="warning" action={{ label: "다시 시도", onClick: () => void disk.refetch() }}>디스크 사용량을 받지 못했습니다. 감독 데몬이 응답해야 읽을 수 있습니다</Notice>
      )}
      {coverage.isPending && disk.isPending ? (
        <Skeleton label="날짜별 자료를 불러오는 중" />
      ) : dates.length === 0 ? (
        <Empty>{days === undefined && sizes === undefined ? UNKNOWN_LABEL : "정리된 날짜가 없습니다."}</Empty>
      ) : (
        <Table label="날짜별 자료" head={["날짜", "상태", "원문 대조", "받은 / 계획", "원문", "정리본"]}>
          {dates.map((date) => {
            const day = days?.find((entry) => entry.date === date);
            const size = sizes?.find((entry) => entry.date === date);
            const state = day === undefined ? undefined : dayStateOf(day.state);
            const missing = days === undefined ? UNKNOWN_LABEL : "—";
            return (
              <tr key={date}>
                <Cell first>{dateText(date)}</Cell>
                <Cell>{state === undefined ? missing : <Status tone={state.tone}>{state.label}</Status>}</Cell>
                <Cell>{day === undefined || day.verified === null ? missing : day.verified ? "통과" : "실패"}</Cell>
                <Cell>{day === undefined ? missing : coverageRatio(day)}</Cell>
                <Cell>{bytes(size?.raw)}</Cell>
                <Cell>{bytes(size?.store)}</Cell>
              </tr>
            );
          })}
        </Table>
      )}
    </Section>
  );
}

function DiskSpace({ disk }: { readonly disk: CollectorDisk }) {
  const use = diskUse(disk);
  if (use === null) return <Empty>파일 시스템 용량을 읽지 못했습니다.</Empty>;
  return (
    <div className="ops-disk">
      <p className="ops-lim-line">
        <span>쓰는 중</span>
        <span className="ops-lim-values num">
          <b>{bytesText(use.used)}</b> / {bytesText(use.total)}
        </span>
      </p>
      <Meter ratio={use.ratio} hot={use.hot} />
      <p className="ops-note num">여유 {bytesText(use.free)}</p>
    </div>
  );
}

function Disk({ query }: { readonly query: Queries["disk"] }) {
  return (
    <Section id="collector-disk" title="디스크">
      {query.data !== undefined ? (
        <DiskSpace disk={query.data} />
      ) : query.isError ? (
        <ErrorState message="디스크 사용량을 받지 못했습니다. 감독 데몬이 응답해야 읽을 수 있습니다" retry={() => void query.refetch()} />
      ) : (
        <Skeleton label="디스크 사용량을 불러오는 중" />
      )}
    </Section>
  );
}

function Pane({ id, status, coverage, disk }: Queries & { readonly id: CollectorTopicId }): ReactNode {
  const page = status.data;
  const state = page?.status ?? null;
  switch (id) {
    case "now":
      return <Now page={page} />;
    case "lag":
      return (
        <>
          <FeedLagSection />
          {state !== null && <KeyLagTable keys={state.keys} />}
        </>
      );
    case "days":
      return <Days coverage={coverage} disk={disk} />;
    case "univ":
      return state === null ? <Empty>{UNKNOWN_LABEL}</Empty> : <Universe changes={state.universe_changes} alerts={state.alerts} />;
    case "obs":
      return state === null ? <Empty>{UNKNOWN_LABEL}</Empty> : <Observation day={state.observation_day} />;
    case "disk":
      return <Disk query={disk} />;
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

export function CollectorTab(queries: Queries) {
  const { status, coverage, disk } = queries;
  const queryClient = useQueryClient();
  const dropBoardData = () => queryClient.removeQueries({ queryKey: ["collector"], predicate: (query) => query.queryKey[1] !== "access" });
  return (
    <BoardErrorBoundary onRetry={dropBoardData}>
      <TopicSplit
        topics={collectorTopics(status.data ?? null, coverage.data ?? null, disk.data ?? null)}
        ready={!status.isPending}
        notice={
          status.isError && (
            <Notice tone="warning" action={{ label: "다시 시도", onClick: () => void status.refetch() }}>
              {status.isLoadingError ? "시세 수신 현황을 불러오지 못했습니다" : "최신 상태를 받지 못해 마지막으로 받은 상태를 보입니다"}
            </Notice>
          )
        }
      >
        {(id) => <Pane id={id} {...queries} />}
      </TopicSplit>
    </BoardErrorBoundary>
  );
}
