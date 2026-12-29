import { useState } from "react";
import { Navigate } from "react-router";
import type { CollectorKey } from "../../api/generated/CollectorKey";
import type { OpsFeedLag } from "../../api/generated/contract/OpsFeedLag";
import type { OpsTrafficRange } from "../../api/generated/contract/OpsTrafficRange";
import { useOpsFeedLag } from "../../api/ops";
import { formatKstClock } from "../../lib/time";
import { Cell, Empty, Section, Status, Table } from "../collector-board/parts";
import { ErrorState, Skeleton } from "../overlay/State";
import { Segmented } from "../ui/Segmented";
import { LATE_CONNECTION_SECS } from "./collectorTopics";
import { formatCount } from "./statusModel";
import { type PanelSpec, RANGE_OPTIONS, type Timeline, TimelineCharts } from "./TrafficChart";
import { lastKnownSlot } from "./trafficModel";

function panels(lag: OpsFeedLag): readonly PanelSpec[] {
  return [
    {
      title: "호가 지연",
      unit: "초",
      lines: [
        { key: "lag-median", label: "중간값", values: lag.medianSecs },
        { key: "lag-max", label: "가장 늦은 호가", values: lag.maxSecs },
      ],
    },
    {
      title: "인터넷 응답",
      unit: "ms",
      lines: [
        { key: "gateway", label: "공유기", values: lag.gatewayMs },
        { key: "internet", label: "외부 인터넷", values: lag.internetMs },
      ],
    },
    {
      title: "응답 없음",
      unit: "번",
      lines: [
        { key: "gateway", label: "공유기", values: lag.gatewayLost },
        { key: "internet", label: "외부 인터넷", values: lag.internetLost },
      ],
    },
  ];
}

const timelineOf = ({ range, from, stepSecs, medianSecs }: OpsFeedLag): Timeline => ({ range, from, stepSecs, count: medianSecs.length, partial: [], partialText: () => null });

const hasRecord = (lag: OpsFeedLag): boolean => lastKnownSlot([lag.medianSecs, lag.gatewayMs, lag.internetMs, lag.internetLost]) !== null;

export function FeedLagSection() {
  const [range, setRange] = useState<OpsTrafficRange>("today");
  const query = useOpsFeedLag(range);
  if (query.data?.kind === "denied") return <Navigate to="/" replace />;
  const lag = query.data?.lag;
  return (
    <Section id="ops-feed-lag" title="시세 지연" note={<Segmented<OpsTrafficRange> label="기간" options={RANGE_OPTIONS} value={range} onChange={setRange} size="sm" />}>
      {lag === undefined ? (
        query.isError ? (
          <ErrorState message="시세 지연 기록을 불러오지 못했습니다" retry={() => void query.refetch()} />
        ) : (
          <Skeleton label="시세 지연 기록을 불러오는 중" />
        )
      ) : !hasRecord(lag) ? (
        <Empty>아직 기록이 없습니다.</Empty>
      ) : (
        <>
          <p className="ops-traffic-note">증권사가 적은 호가 시각과 받은 시각의 차이입니다. 때마다 가장 밀린 연결의 값을 보입니다.</p>
          <TimelineCharts key={lag.range} label="시세 지연" timeline={timelineOf(lag)} specs={panels(lag)} />
        </>
      )}
    </Section>
  );
}

export function KeyLagTable({ keys }: { readonly keys: readonly CollectorKey[] }) {
  const rows = keys.flatMap(({ name, quote_lag: [latest] = [] }) => (latest === undefined ? [] : [{ name, latest }]));
  return (
    <Section id="collector-key-lag" title="키별 호가 지연" note="마지막으로 잰 1분">
      {rows.length === 0 ? (
        <Empty>아직 기록이 없습니다.</Empty>
      ) : (
        <Table label="키별 호가 지연" head={["키", "시각", "중간값", "가장 늦은 호가", "호가 수"]}>
          {rows.map(({ name, latest }) => (
            <tr key={name}>
              <Cell first>{name}</Cell>
              <Cell>{formatKstClock(latest.minute * 60)}</Cell>
              <Cell>{latest.median_secs >= LATE_CONNECTION_SECS ? <Status tone="warn">{latest.median_secs}초</Status> : `${latest.median_secs}초`}</Cell>
              <Cell>{latest.max_secs}초</Cell>
              <Cell>{formatCount(latest.books)}</Cell>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}
