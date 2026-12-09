import { memo } from "react";
import type { OpsBoard } from "../../api/generated/contract/OpsBoard";
import type { OpsReadClass } from "../../api/generated/contract/OpsReadClass";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import { receivedAtText, type Tone } from "../collector-board/labels";
import { Cell, Empty, Section, Status, Table } from "../collector-board/parts";
import {
  AGE_WARN_SECS,
  ageDisplay,
  boardKindLabel,
  boardWarnThreshold,
  formatCell,
  formatCount,
  formatFramesPerBatch,
  formatUsdMicros,
  readClassLabel,
  sourcePhaseMeta,
  UNKNOWN_LABEL,
} from "./statusModel";

const MetricRow = memo(function MetricRow({ label, value, warn = false }: { readonly label: string; readonly value: string; readonly warn?: boolean }) {
  return (
    <tr>
      <Cell first>{label}</Cell>
      <Cell>
        <span className={warn ? "num text-warning" : "num"} data-warn={warn ? "true" : "false"}>
          {value}
        </span>
      </Cell>
    </tr>
  );
});

const StatusMetricRow = memo(function StatusMetricRow({ label, statusText, tone }: { readonly label: string; readonly statusText: string; readonly tone: Tone }) {
  return (
    <tr>
      <Cell first>{label}</Cell>
      <Cell>
        <Status tone={tone}>{statusText}</Status>
      </Cell>
    </tr>
  );
});

const RejectionRow = memo(function RejectionRow({ readClass, count }: { readonly readClass: OpsReadClass; readonly count: number }) {
  return (
    <tr>
      <Cell first>{readClassLabel(readClass)}</Cell>
      <Cell><span className="num">{formatCount(count)}</span></Cell>
    </tr>
  );
});

const SharedBoardRow = memo(function SharedBoardRow({ board, generatedAt }: { readonly board: OpsBoard; readonly generatedAt: number }) {
  const age = ageDisplay(generatedAt, board.asOf, boardWarnThreshold(board.kind));
  return (
    <tr>
      <Cell first>{boardKindLabel(board.kind)}</Cell>
      <Cell><span className="num">{board.asOf === null ? UNKNOWN_LABEL : receivedAtText(board.asOf)}</span></Cell>
      <Cell>
        <span className={age.warn ? "num text-warning" : "num"} data-warn={age.warn ? "true" : "false"}>
          {age.text}
        </span>
      </Cell>
    </tr>
  );
});

function ScreenerCopyTable({
  copy,
  generatedAt,
}: {
  readonly copy: Extract<OpsStatus["screenerCopy"], { state: "known" }>["value"];
  readonly generatedAt: number;
}) {
  const age = ageDisplay(generatedAt, copy.modifiedAt, AGE_WARN_SECS.screenerCopy);
  return (
    <Table label="스크리너 사본" head={["항목", "값"]}>
      <StatusMetricRow
        key="enabled"
        label="사용"
        statusText={copy.enabled ? "켜짐" : "꺼짐"}
        tone={copy.enabled ? "ok" : "idle"}
      />
      <MetricRow
        key="generation"
        label="세대"
        value={copy.generation === null ? UNKNOWN_LABEL : formatCount(copy.generation)}
      />
      <MetricRow
        key="modifiedAt"
        label="수정 시각"
        value={copy.modifiedAt === null ? UNKNOWN_LABEL : receivedAtText(copy.modifiedAt)}
      />
      <MetricRow key="age" label="경과" value={age.text} warn={age.warn} />
    </Table>
  );
}

function UpstreamTable({
  upstream,
  generatedAt,
}: {
  readonly upstream: Extract<OpsStatus["upstream"], { state: "known" }>["value"];
  readonly generatedAt: number;
}) {
  const phase = sourcePhaseMeta(upstream.phase);
  const age = ageDisplay(generatedAt, upstream.observedAt, AGE_WARN_SECS.upstream);
  return (
    <Table label="시세 원천" head={["항목", "값"]}>
      <StatusMetricRow key="phase" label="상태" statusText={phase.label} tone={phase.tone} />
      <MetricRow key="observedAt" label="확인 시각" value={receivedAtText(upstream.observedAt)} />
      <MetricRow key="age" label="경과" value={age.text} warn={age.warn} />
    </Table>
  );
}

export function ServiceStatus({ status }: { readonly status: OpsStatus }) {
  const { accounts, reads, sharedData, screenerCopy, upstream, assist, hub, generatedAt } = status;

  return (
    <div className="sys-stack">
      <Section id="ops-accounts" title="계정">
        <Table label="계정" head={["항목", "값"]}>
          <MetricRow key="count" label="계정 수" value={formatCell(accounts.count, formatCount)} />
          <MetricRow key="limit" label="가입 상한" value={accounts.limit === 0 ? "한도 없음" : formatCount(accounts.limit)} />
        </Table>
      </Section>

      <Section id="ops-reads" title="읽기 한도">
        {reads.rejections.length === 0 ? (
          <Empty>기록된 거절이 없습니다.</Empty>
        ) : (
          <Table label="읽기 한도 거절" head={["분류", "거절 수"]}>
            {reads.rejections.map((entry) => (
              <RejectionRow key={entry.class} readClass={entry.class} count={entry.count} />
            ))}
          </Table>
        )}
        <Table label="조회 차선·백테스트 대기" head={["항목", "값"]}>
          <MetricRow key="lanes-open" label="열린 조회 차선" value={formatCell(reads.queryLanes, (v) => formatCount(v.open))} />
          <MetricRow key="lanes-cooling" label="쉬는 조회 차선" value={formatCell(reads.queryLanes, (v) => formatCount(v.cooling))} />
          <MetricRow key="backtest-running" label="실행 중 백테스트" value={formatCell(reads.backtest, (v) => formatCount(v.running))} />
          <MetricRow key="backtest-waiting" label="대기 중 백테스트" value={formatCell(reads.backtest, (v) => formatCount(v.waiting))} />
        </Table>
      </Section>

      <Section id="ops-shared-data" title="공용 자료">
        {sharedData.state === "unknown" ? (
          <Empty>{UNKNOWN_LABEL}</Empty>
        ) : sharedData.value.length === 0 ? (
          <Empty>등록된 공용 자료가 없습니다.</Empty>
        ) : (
          <Table label="공용 자료" head={["자료", "기준 시각", "나이"]}>
            {sharedData.value.map((board) => (
              <SharedBoardRow key={board.kind} board={board} generatedAt={generatedAt} />
            ))}
          </Table>
        )}
      </Section>

      <Section id="ops-screener-copy" title="스크리너 사본">
        {screenerCopy.state === "unknown" ? (
          <Empty>{UNKNOWN_LABEL}</Empty>
        ) : (
          <ScreenerCopyTable copy={screenerCopy.value} generatedAt={generatedAt} />
        )}
      </Section>

      <Section id="ops-upstream" title="시세 원천">
        {upstream.state === "unknown" ? (
          <Empty>{UNKNOWN_LABEL}</Empty>
        ) : (
          <UpstreamTable upstream={upstream.value} generatedAt={generatedAt} />
        )}
      </Section>

      <Section id="ops-assist" title="AI 보조">
        <Table label="AI 보조" head={["항목", "값"]}>
          <StatusMetricRow
            key="enabled"
            label="상태"
            statusText={assist.enabled ? "켜짐" : "꺼짐"}
            tone={assist.enabled ? "ok" : "idle"}
          />
          <MetricRow key="today-calls" label="오늘 호출" value={formatCell(assist.today, (v) => formatCount(v.calls))} />
          <MetricRow key="today-cost" label="오늘 비용" value={formatCell(assist.today, (v) => formatUsdMicros(v.costMicros))} />
          <MetricRow key="today-held" label="오늘 예약 비용" value={formatCell(assist.today, (v) => formatUsdMicros(v.heldMicros))} />
          <MetricRow key="month-calls" label="이번 달 호출" value={formatCell(assist.month, (v) => formatCount(v.calls))} />
          <MetricRow key="month-cost" label="이번 달 비용" value={formatCell(assist.month, (v) => formatUsdMicros(v.costMicros))} />
          <MetricRow key="month-held" label="이번 달 예약 비용" value={formatCell(assist.month, (v) => formatUsdMicros(v.heldMicros))} />
        </Table>
      </Section>

      <Section id="ops-hub" title="실시간 허브">
        {hub.state === "unknown" ? (
          <Empty>{UNKNOWN_LABEL}</Empty>
        ) : (
          <Table label="실시간 허브" head={["항목", "값"]}>
            <MetricRow key="connections" label="연결" value={formatCount(hub.value.connections)} />
            <MetricRow key="batches" label="전송 묶음" value={formatCount(hub.value.batches)} />
            <MetricRow key="framesSent" label="전송 프레임" value={formatCount(hub.value.framesSent)} />
            <MetricRow key="framesPerBatch" label="묶음당 프레임" value={formatFramesPerBatch(hub.value.framesSent, hub.value.batches)} />
            <MetricRow key="framesDropped" label="건너뛴 프레임" value={formatCount(hub.value.framesDropped)} warn={hub.value.framesDropped > 0} />
            <StatusMetricRow
              key="tapPlan"
              label="수집 계획 적재"
              statusText={hub.value.tap.planLoaded ? "적재됨" : "미적재"}
              tone={hub.value.tap.planLoaded ? "ok" : "warn"}
            />
            <MetricRow key="tapSymbols" label="수집 종목" value={formatCount(hub.value.tap.collectedSymbols)} />
            <MetricRow key="tapInterrupted" label="끊긴 스트림" value={formatCount(hub.value.tap.interruptedStreams)} warn={hub.value.tap.interruptedStreams > 0} />
            <StatusMetricRow
              key="whaleSource"
              label="고래 원천"
              statusText={hub.value.whaleSource ? "켜짐" : "꺼짐"}
              tone={hub.value.whaleSource ? "ok" : "idle"}
            />
          </Table>
        )}
      </Section>
    </div>
  );
}
