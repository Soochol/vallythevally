import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";
import type { BacktestExitReason } from "../../../api/generated/BacktestExitReason";
import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";
import { usePlotWidth } from "../../journal-page/usePlotWidth";
import { CodeCondition, type CodeReader } from "./CodeCondition";
import { domainOf, dotPath, exitScale, reasonCounts, snapped, tradeDots, type ExitDomain, type ExitScale } from "./exitPicture";
import { AT_LABEL } from "./fillTimes";
import { EXITS, plainText, type ConditionRow, type ExitCall, type ExitSetting, type KeptExit, type Part, type RuleBoard } from "./ruleSentence";

const HEIGHT = 212;
const WIDEST = 620;
const NARROWEST = 280;
const GRIP = 14;
const LABEL_GAP = 27;
const SHORTEST_LINE = 96;

type Dragged = "take_profit" | "stop_loss" | "time_stop";

const LINE_NAME: Record<Dragged, string> = { take_profit: "익절 선", stop_loss: "손절 선", time_stop: "최대 보유 선" };

const STEPS: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 };

const specOf = (call: ExitCall) => EXITS.find((item) => item.call === call)!;

const reasonLabel = (reason: BacktestExitReason) => (reason === "signal" ? "조건" : reason === "rebalance" ? "리밸런싱" : specOf(reason).label);

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Props {
  exits: RuleBoard["exits"];
  sells: ConditionRow[];
  kept: RuleBoard["kept"];
  holdAt: RuleBoard["holdAt"];
  absent: ExitCall[];
  columns: BacktestTradeColumns | null;
  stale: boolean;
  live: boolean;
  render: (part: Part, key: string) => ReactNode;
  reader: CodeReader;
  canAdd: (call: ExitCall) => boolean;
  onAdd: (call: ExitCall) => void;
  onSet: (call: ExitCall, value: number, merge: boolean) => boolean;
  note: ReactNode;
}

const valueAt = (call: Dragged, scale: ExitScale, x: number, y: number) => (call === "time_stop" ? scale.barsAt(x) : call === "take_profit" ? scale.pctAt(y) : -scale.pctAt(y));

const lineAt = (call: Dragged, scale: ExitScale, value: number) => (call === "time_stop" ? scale.x(value) : scale.y(call === "take_profit" ? value : -value));

function ExitGrip({ call, setting, box, scale, live, onSet, onHold }: { call: Dragged; setting: ExitSetting; box: Box; scale: ExitScale; live: boolean; onSet: Props["onSet"]; onHold: (held: boolean) => void }) {
  const drag = useRef<{ offset: number; value: number; wrote: boolean } | null>(null);
  const flat = call !== "time_stop";

  const pointed = (event: PointerEvent<HTMLDivElement>) => {
    const origin = event.currentTarget.parentElement!.getBoundingClientRect();
    return { x: event.clientX - origin.left, y: event.clientY - origin.top };
  };
  const release = () => {
    if (!drag.current) return;
    drag.current = null;
    onHold(false);
  };
  const press = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !live) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    const at = pointed(event);
    drag.current = { offset: (flat ? at.y : at.x) - lineAt(call, scale, setting.value), value: setting.value, wrote: false };
    onHold(true);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const held = drag.current;
    if (!held) return;
    const at = pointed(event);
    const next = snapped(valueAt(call, scale, at.x - held.offset, at.y - held.offset), setting);
    if (next === held.value || !onSet(call, next, held.wrote)) return;
    held.value = next;
    held.wrote = true;
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === "Home" ? setting.low : event.key === "End" ? setting.high : STEPS[event.key] === undefined ? null : snapped(setting.value + STEPS[event.key]! * setting.step, setting);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (live && next !== setting.value) onSet(call, next, false);
  };

  return (
    <div
      className="bt-exit-grip"
      data-exit={call}
      role="slider"
      tabIndex={0}
      aria-label={LINE_NAME[call]}
      aria-orientation={flat ? "vertical" : "horizontal"}
      aria-valuenow={setting.value}
      aria-valuemin={setting.low}
      aria-valuemax={setting.high}
      aria-valuetext={setting.part.text}
      aria-disabled={live ? undefined : true}
      style={box}
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={key}
    />
  );
}

export function ExitPicture({ exits, sells, kept, holdAt, absent, columns, stale, live, render, reader, canAdd, onAdd, onSet, note }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const width = Math.min(WIDEST, usePlotWidth(frame, NARROWEST));
  const [frozen, setFrozen] = useState<ExitDomain | null>(null);
  const dots = columns ? tradeDots(columns) : [];
  const counts = columns && dots.length > 0 ? reasonCounts(columns) : null;
  const domain = domainOf(dots, { gainMax: exits.take_profit?.high ?? specOf("take_profit").high, lossMax: exits.stop_loss?.high ?? specOf("stop_loss").high, barsMax: exits.time_stop?.high ?? specOf("time_stop").high });
  const scale = exitScale(frozen ?? domain, { width, height: HEIGHT });
  const hold = (held: boolean) => setFrozen(held ? domain : null);

  const drawn = (call: Dragged) => exits[call] !== undefined || absent.includes(call);
  const shownValue = (call: Dragged) => exits[call]?.value ?? specOf(call).initial;
  const holdX = scale.x(shownValue("time_stop"));
  const lineEnd = exits.time_stop ? Math.max(holdX, scale.left + SHORTEST_LINE) : scale.right;
  const takeY = lineAt("take_profit", scale, shownValue("take_profit"));
  const stopY = lineAt("stop_loss", scale, shownValue("stop_loss"));
  const zoneEnd = exits.time_stop ? holdX : scale.right;
  const top = drawn("take_profit") ? takeY : scale.mid;
  const bottom = drawn("stop_loss") ? stopY : scale.mid;

  const counted = (reason: BacktestExitReason, lead = "") =>
    counts && (
      <small className="bt-exit-count bt-num" data-stale={stale ? "" : undefined}>
        {lead}
        {(counts[reason] ?? 0).toLocaleString("ko-KR")}번
      </small>
    );
  const adds = (call: ExitCall) => (
    <button type="button" className="btn btn-ghost btn-sm" disabled={!live || !canAdd(call)} onClick={() => onAdd(call)}>
      {specOf(call).label} 넣기
    </button>
  );
  const label = (call: Dragged, y: number, content: ReactNode) =>
    drawn(call) && (
      <div className="bt-exit-note" data-exit={call} style={{ left: lineEnd + 14, top: y }}>
        {exits[call] ? content : adds(call)}
      </div>
    );
  const grip = (call: Dragged, box: Box) => {
    const setting = exits[call];
    return setting && setting.part.kind === "number" && <ExitGrip call={call} setting={setting} box={box} scale={scale} live={live} onSet={onSet} onHold={hold} />;
  };

  const trailing = exits.trailing_stop;
  const ways = Object.keys(exits).length + sells.length + kept.length;
  const losses = dots.filter((dot) => dot.pct <= 0);
  const gains = dots.filter((dot) => dot.pct > 0);
  const unread = kept.filter((line) => line.reason !== "signal");
  const conditions: ({ row: ConditionRow } | { line: KeptExit })[] = [...sells.map((row) => ({ row })), ...kept.filter((line) => line.reason === "signal").map((line) => ({ line }))];
  const placed = new Set<BacktestExitReason>([...Object.keys(exits) as ExitCall[], ...unread.map((line) => line.reason), ...(conditions.length > 0 ? ["signal" as const] : [])]);
  const unplaced = (Object.keys(counts ?? {}) as BacktestExitReason[]).filter((reason) => !placed.has(reason));

  const keptItem = (line: KeptExit, count: ReactNode) => (
    <li key={line.line} data-line={line.line} data-kept="">
      <b className="bt-rule-name">{line.head}</b>
      <span className="bt-condition-text">{plainText(line.parts)}</span>
      {count}
    </li>
  );
  const conditionText = (row: ConditionRow) => (row.parts ? <span className="bt-condition-text">{row.parts.map((part, index) => render(part, `${index}`))}</span> : <CodeCondition row={row} reader={reader} />);

  return (
    <section className="bt-sell" aria-label="파는 조건">
      <header className="bt-side-top">
        <h3>팔 때</h3>
        {ways > 1 && <small>하나라도 맞으면</small>}
      </header>
      {note}
      <div ref={frame} className="bt-exit-frame">
        <div className="bt-exit-picture" style={{ width, height: HEIGHT }}>
          <svg width={width} height={HEIGHT} aria-hidden="true">
            {exits.take_profit && <rect className="bt-exit-gain" x={scale.left} y={takeY} width={zoneEnd - scale.left} height={scale.mid - takeY} />}
            {exits.stop_loss && <rect className="bt-exit-loss" x={scale.left} y={scale.mid} width={zoneEnd - scale.left} height={stopY - scale.mid} />}
            <path className="bt-exit-zero" d={`M${scale.left} ${scale.mid}H${lineEnd}`} />
            <g data-stale={stale ? "" : undefined}>
              <path className="bt-exit-dots" data-dir="up" d={dotPath(gains, scale)} />
              <path className="bt-exit-dots" data-dir="down" d={dotPath(losses, scale)} />
            </g>
            {drawn("take_profit") && <path className="bt-exit-line" data-exit="take_profit" data-ghost={exits.take_profit ? undefined : ""} d={`M${scale.left} ${takeY}H${lineEnd}`} />}
            {drawn("stop_loss") && <path className="bt-exit-line" data-exit="stop_loss" data-ghost={exits.stop_loss ? undefined : ""} d={`M${scale.left} ${stopY}H${lineEnd}`} />}
            {drawn("time_stop") && <path className="bt-exit-line" data-exit="time_stop" data-ghost={exits.time_stop ? undefined : ""} d={`M${holdX} ${top}V${bottom}`} />}
            <circle className="bt-exit-buy" cx={scale.left} cy={scale.mid} r={5} />
          </svg>
          {grip("take_profit", { left: scale.left, top: Math.min(takeY, scale.mid - GRIP / 2) - GRIP / 2, width: lineEnd - scale.left, height: GRIP })}
          {grip("stop_loss", { left: scale.left, top: Math.max(stopY, scale.mid + GRIP / 2) - GRIP / 2, width: lineEnd - scale.left, height: GRIP })}
          {grip("time_stop", { left: holdX - GRIP / 2, top: top + GRIP / 2, width: GRIP, height: Math.max(GRIP, bottom - top - GRIP) })}
          {label("take_profit", Math.min(takeY, scale.mid - LABEL_GAP), (
            <>
              익절 {exits.take_profit && render(exits.take_profit.part, "take_profit")}
              {counted("take_profit")}
            </>
          ))}
          {label("time_stop", scale.mid, (
            <>
              {exits.time_stop && render(exits.time_stop.part, "time_stop")} 뒤
              {holdAt && render({ kind: "choice", text: AT_LABEL[holdAt], side: "sell", value: holdAt }, "holdAt")}
              {counted("time_stop")}
            </>
          ))}
          {label("stop_loss", Math.max(stopY, scale.mid + LABEL_GAP), (
            <>
              손절 {exits.stop_loss && render(exits.stop_loss.part, "stop_loss")}
              {counted("stop_loss")}
            </>
          ))}
        </div>
      </div>
      <ul className="bt-sells" aria-label="그 밖의 파는 조건">
        {conditions.length > 1 ? (
          <li className="bt-sell-any">
            <b className="bt-rule-name">조건</b>
            {counted("signal", "합쳐서 ")}
            <ul>
              {conditions.map((condition) =>
                "row" in condition ? (
                  <li key={condition.row.key} data-line={condition.row.at.line}>
                    {conditionText(condition.row)}
                  </li>
                ) : (
                  keptItem(condition.line, null)
                ),
              )}
            </ul>
          </li>
        ) : (
          conditions.map((condition) =>
            "row" in condition ? (
              <li key={condition.row.key} data-line={condition.row.at.line}>
                <b className="bt-rule-name">조건</b>
                {conditionText(condition.row)}
                {counted("signal")}
              </li>
            ) : (
              keptItem(condition.line, counted("signal"))
            ),
          )
        )}
        {trailing && (
          <li>
            <b className="bt-rule-name">트레일링 스톱</b>
            <span className="bt-condition-text">고점에서 {render(trailing.part, "trailing_stop")} 내려오면</span>
            {counted("trailing_stop")}
          </li>
        )}
        {unread.map((line, at) => keptItem(line, unread.findIndex((other) => other.reason === line.reason) === at && counted(line.reason)))}
        {unplaced.map((reason) => (
          <li key={reason}>
            <b className="bt-rule-name">{reasonLabel(reason)}</b>
            {counted(reason)}
          </li>
        ))}
        {absent.includes("trailing_stop") && <li>{adds("trailing_stop")}</li>}
      </ul>
    </section>
  );
}
