import type { ReactNode } from "react";
import type { OpsBoard } from "../../api/generated/contract/OpsBoard";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import type { Tone } from "../collector-board/labels";
import { Cell, Empty, Section, Status, Table, toneText } from "../collector-board/parts";
import { ServiceControls } from "./ServiceControls";
import { TrafficSection } from "./TrafficChart";
import {
  AGE_WARN_SECS,
  ageDisplay,
  attentionItems,
  boardAgeDisplay,
  boardKindLabel,
  formatBudgetMicros,
  formatCell,
  formatCount,
  formatFramesPerBatch,
  formatUsdMicros,
  lateBoardsFirst,
  readClassLabel,
  sameDayTimeText,
  sourcePhaseMeta,
  UNKNOWN_LABEL,
  unknownCount,
} from "./statusModel";

function Figure({ label, value, note, tone }: { readonly label: string; readonly value: string; readonly note: string; readonly tone?: Tone }) {
  return (
    <div className="ops-figure">
      <dt>{label}</dt>
      <dd className={tone === undefined ? "num" : toneText(tone)} data-unknown={value === UNKNOWN_LABEL ? "" : undefined}>
        {tone === undefined ? value : <Status tone={tone}>{value}</Status>}
      </dd>
      <dd className="ops-figure-note">{note}</dd>
    </div>
  );
}

function Fact({ label, warn = false, children }: { readonly label: string; readonly warn?: boolean; readonly children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={warn ? "num text-warning" : "num"} data-warn={warn ? "true" : "false"}>{children}</dd>
    </div>
  );
}

function OnOff({ on, labels = ["켜짐", "꺼짐"], offTone = "idle" }: { readonly on: boolean; readonly labels?: readonly [string, string]; readonly offTone?: Tone }) {
  return <Status tone={on ? "ok" : offTone}>{on ? labels[0] : labels[1]}</Status>;
}

function Attention({ status }: { readonly status: OpsStatus }) {
  const items = attentionItems(status);
  const unknown = unknownCount(status);
  const unknownText = unknown === 0 ? null : `알 수 없는 항목 ${unknown}개`;
  if (items.length === 0) {
    return (
      <div role="status" aria-label="확인할 것" className="ops-attention">
        <Status tone="ok">확인할 것이 없습니다</Status>
        {unknownText !== null && <span className="ops-attention-detail">{unknownText}</span>}
      </div>
    );
  }
  return (
    <div role="status" aria-label="확인할 것" data-warn="true" className="ops-attention">
      <Status tone="warn"><strong className="font-semibold">확인할 것 {items.length}</strong></Status>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <strong className="font-semibold">{item.title}</strong>
            <span className="ops-attention-detail">{item.detail}</span>
          </li>
        ))}
      </ul>
      {unknownText !== null && <span className="ops-attention-detail">{unknownText}</span>}
    </div>
  );
}

function Figures({ status }: { readonly status: OpsStatus }) {
  const { accounts, reads, upstream, assist, hub, generatedAt } = status;
  const phase = upstream.state === "known" ? sourcePhaseMeta(upstream.value.phase) : null;
  const rejected = reads.rejections.reduce((sum, entry) => sum + entry.count, 0);
  const mostRejected = [...reads.rejections].sort((a, b) => b.count - a.count)[0];
  return (
    <dl aria-label="핵심 숫자" role="group" className="ops-figures">
      <Figure
        label="시세 원천"
        value={phase?.label ?? UNKNOWN_LABEL}
        tone={phase?.tone}
        note={upstream.state === "known" ? `${ageDisplay(generatedAt, upstream.value.observedAt, AGE_WARN_SECS.upstream).text} 확인` : "확인 시각 없음"}
      />
      <Figure
        label="실시간 연결"
        value={formatCell(hub, (value) => formatCount(value.connections))}
        note={`끊긴 스트림 ${formatCell(hub, (value) => formatCount(value.tap.interruptedStreams))}`}
      />
      <Figure
        label="계정"
        value={formatCell(accounts.count, formatCount)}
        note={`가입 상한 ${formatCount(accounts.limit)}`}
      />
      <Figure label="읽기 거절" value={`${formatCount(rejected)}건`} note={mostRejected === undefined || rejected === 0 ? "기록된 거절 없음" : `${readClassLabel(mostRejected.class)} ${formatCount(mostRejected.count)}건`} />
      <Figure
        label="오늘 AI 비용"
        value={formatCell(assist.today, (value) => formatUsdMicros(value.costMicros))}
        note={`${assist.enabled ? "켜짐" : "꺼짐"} · 하루 예산 ${formatCell(assist.dailyBudgetMicros, formatBudgetMicros)} · 호출 ${formatCell(assist.today, (value) => formatCount(value.calls))}`}
      />
    </dl>
  );
}

function SharedBoardRow({ board, generatedAt }: { readonly board: OpsBoard; readonly generatedAt: number }) {
  const age = boardAgeDisplay(board, generatedAt);
  const label = boardKindLabel(board.kind);
  return (
    <tr>
      <Cell first>{age.warn ? <Status tone="warn">{label}</Status> : label}</Cell>
      <Cell><span className="num text-text-2">{board.asOf === null ? "—" : sameDayTimeText(board.asOf, generatedAt)}</span></Cell>
      <Cell>
        <span className={age.warn ? "num text-warning" : "num"} data-warn={age.warn ? "true" : "false"}>{age.text}</span>
      </Cell>
    </tr>
  );
}

function SharedData({ status }: { readonly status: OpsStatus }) {
  const { sharedData, generatedAt } = status;
  return (
    <Section id="ops-shared-data" title="공용 자료">
      {sharedData.state === "unknown" ? (
        <Empty>{UNKNOWN_LABEL}</Empty>
      ) : sharedData.value.length === 0 ? (
        <Empty>등록된 공용 자료가 없습니다.</Empty>
      ) : (
        <Table label="공용 자료" head={["자료", "기준 시각", "지난 시간"]}>
          {lateBoardsFirst(sharedData.value, generatedAt).map((board) => (
            <SharedBoardRow key={board.kind} board={board} generatedAt={generatedAt} />
          ))}
        </Table>
      )}
    </Section>
  );
}

function Hub({ hub }: { readonly hub: OpsStatus["hub"] }) {
  if (hub.state === "unknown") return <Section id="ops-hub" title="실시간 허브"><Empty>{UNKNOWN_LABEL}</Empty></Section>;
  const { connections, batches, framesSent, framesDropped, tap, whaleSource } = hub.value;
  return (
    <Section id="ops-hub" title="실시간 허브">
      <dl className="ops-facts">
        <Fact label="연결">{formatCount(connections)}</Fact>
        <Fact label="수신 종목">{formatCount(tap.collectedSymbols)}</Fact>
        <Fact label="끊긴 스트림" warn={tap.interruptedStreams > 0}>{formatCount(tap.interruptedStreams)}</Fact>
        <Fact label="건너뛴 프레임" warn={framesDropped > 0}>{formatCount(framesDropped)}</Fact>
        <Fact label="전송 묶음">{formatCount(batches)}</Fact>
        <Fact label="전송 프레임">{formatCount(framesSent)}</Fact>
        <Fact label="묶음당 프레임">{formatFramesPerBatch(framesSent, batches)}</Fact>
        <Fact label="수신 계획 적재"><OnOff on={tap.planLoaded} labels={["적재됨", "미적재"]} offTone="warn" /></Fact>
        <Fact label="고래 원천"><OnOff on={whaleSource} /></Fact>
      </dl>
    </Section>
  );
}

function ScreenerCopy({ copy, generatedAt }: { readonly copy: OpsStatus["screenerCopy"]; readonly generatedAt: number }) {
  if (copy.state === "unknown") return <Section id="ops-screener-copy" title="스크리너 사본"><Empty>{UNKNOWN_LABEL}</Empty></Section>;
  const { enabled, generation, modifiedAt } = copy.value;
  const age = ageDisplay(generatedAt, modifiedAt, AGE_WARN_SECS.screenerCopy);
  return (
    <Section id="ops-screener-copy" title="스크리너 사본">
      <dl className="ops-facts">
        <Fact label="사용"><OnOff on={enabled} /></Fact>
        <Fact label="세대">{generation === null ? UNKNOWN_LABEL : formatCount(generation)}</Fact>
        <Fact label="수정 시각" warn={age.warn}>
          {modifiedAt === null ? UNKNOWN_LABEL : `${sameDayTimeText(modifiedAt, generatedAt)} · ${age.text}`}
        </Fact>
      </dl>
    </Section>
  );
}

function Reads({ reads }: { readonly reads: OpsStatus["reads"] }) {
  return (
    <Section id="ops-reads" title="읽기 한도">
      {reads.rejections.length === 0 && <Empty>기록된 거절이 없습니다.</Empty>}
      <dl className="ops-facts">
        {reads.rejections.map((entry) => (
          <Fact key={entry.class} label={`${readClassLabel(entry.class)} 거절`}>{formatCount(entry.count)}</Fact>
        ))}
        <Fact label="조회 차선">{formatCell(reads.queryLanes, (value) => `열림 ${formatCount(value.open)} · 쉼 ${formatCount(value.cooling)}`)}</Fact>
        <Fact label="백테스트">{formatCell(reads.backtest, (value) => `실행 ${formatCount(value.running)} · 대기 ${formatCount(value.waiting)}`)}</Fact>
      </dl>
    </Section>
  );
}

function Assist({ assist }: { readonly assist: OpsStatus["assist"] }) {
  const rows = [
    ["호출", (value: { calls: number }) => formatCount(value.calls)],
    ["비용", (value: { costMicros: number }) => formatUsdMicros(value.costMicros)],
    ["예약 비용", (value: { heldMicros: number }) => formatUsdMicros(value.heldMicros)],
  ] as const;
  return (
    <Section id="ops-assist" title="AI 보조" note={<OnOff on={assist.enabled} />}>
      <Table label="AI 보조" head={["항목", "오늘", "이번 달"]}>
        {rows.map(([label, format]) => (
          <tr key={label}>
            <Cell first>{label}</Cell>
            <Cell><span className="num">{formatCell(assist.today, format)}</span></Cell>
            <Cell><span className="num">{formatCell(assist.month, format)}</span></Cell>
          </tr>
        ))}
      </Table>
      <dl className="ops-facts">
        <Fact label="하루 예산">{formatCell(assist.dailyBudgetMicros, formatBudgetMicros)}</Fact>
      </dl>
    </Section>
  );
}

export function ServiceStatus({ status, fallback }: { readonly status: OpsStatus | null; readonly fallback: ReactNode }) {
  return (
    <div className="ops-status">
      {status === null ? fallback : <Summary status={status} />}
      <TrafficSection />
      {status !== null && <Details status={status} />}
    </div>
  );
}

function Summary({ status }: { readonly status: OpsStatus }) {
  return (
    <>
      <Attention status={status} />
      <Figures status={status} />
    </>
  );
}

function Details({ status }: { readonly status: OpsStatus }) {
  return (
    <>
      <ServiceControls use={status} />
      <div className="ops-columns">
        <div className="ops-column"><SharedData status={status} /></div>
        <div className="ops-column">
          <Hub hub={status.hub} />
          <ScreenerCopy copy={status.screenerCopy} generatedAt={status.generatedAt} />
        </div>
        <div className="ops-column">
          <Reads reads={status.reads} />
          <Assist assist={status.assist} />
        </div>
      </div>
    </>
  );
}
