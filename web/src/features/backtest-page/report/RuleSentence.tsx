import { type ReactNode, useMemo, useState } from "react";
import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";
import type { LeftOutCondition } from "../../../api/generated/LeftOutCondition";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { appendStatement, locate, periodIn, setLiteral, setParamValue, type Located, type LocatedParam } from "../codeText";
import { BuyConditions } from "./BuyConditions";
import { CloseBuyNotice } from "./CloseBuyNotice";
import type { CodeReader } from "./CodeCondition";
import { ExitPicture } from "./ExitPicture";
import { AT_LABEL, fillTimesOf, fillWords, minBars, retimed } from "./fillTimes";
import { ChoiceChip, NumberChip, type FillOption } from "./NumberChip";
import { figure } from "./phrase";
import { lineAtOffset } from "./conditions";
import { barUnitOf, EXITS, literalsOf, plainText, rowsOf, ruleBoard, type ConditionRow, type ExitCall, type Part, type RuleBoard, type Slot } from "./ruleSentence";

interface Props {
  analysis: ScriptAnalysis | null;
  located: Located | null;
  startedFrom: Located | null;
  current: boolean;
  waiting: boolean;
  analyze: ((source: string) => ScriptAnalysis) | null;
  onTune: (next: Located, merge: boolean) => void;
  onRestructure: (next: Located) => void;
  outcome: ReactNode;
  columns: BacktestTradeColumns | null;
  stale: boolean;
  onOpenCode: CodeReader["onOpenCode"];
  imported?: ImportedNotes;
}

export interface ImportedNotes {
  leftOut: readonly LeftOutCondition[];
  source: ReactNode;
  sell: ReactNode;
}

const NOTHING_LEFT_OUT: readonly LeftOutCondition[] = [];

const nameOfParam = (param: LocatedParam) => param.label ?? param.name ?? `param ${param.id + 1}`;

function stepOf(param: LocatedParam): number {
  if (param.step !== null) return param.step;
  return Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100;
}

const keyOf = (param: LocatedParam) => `${param.id}|${param.name}|${param.low}|${param.high}`;

const SUMMARIZED = /^[^:]*: (.*)(?:일 때|이면) (?:다음 봉 시가|그 봉 종가)에 /;

function boardOf(located: Located, analysis: Extract<ScriptAnalysis, { ok: true }>, initials?: ReadonlyMap<string, number>): RuleBoard {
  const minute = analysis.strategy.minute ?? false;
  return ruleBoard(located.source, analysis.summary, located, barUnitOf(periodIn(located) ?? "1D", minute), minute, initials);
}

export function RuleSentenceView({ analysis, located, startedFrom, current, waiting, analyze, onTune, onRestructure, outcome, columns, stale, onOpenCode, imported }: Props) {
  const fresh = located !== null && current;
  const initialLiterals = useMemo(() => {
    const started = startedFrom && analyze?.(startedFrom.source);
    return startedFrom && started?.ok ? literalsOf(boardOf(startedFrom, started)) : undefined;
  }, [startedFrom, analyze]);
  const built = useMemo(() => (analysis?.ok && fresh ? boardOf(located, analysis, initialLiterals) : null), [analysis, located, fresh, initialLiterals]);
  const [kept, setKept] = useState(built && located ? { board: built, source: located.source } : null);
  if (built !== null && located !== null && built !== kept?.board) setKept({ board: built, source: located.source });
  const shown = built && located ? { board: built, source: located.source } : kept;
  const removable = useMemo(() => new Set((built ? rowsOf(built.buy.items) : []).flatMap((row) => (row.without !== null && (analyze?.(row.without).ok ?? false) ? [row.without] : []))), [built, analyze]);

  const frame = (sides: ReactNode, foot?: ReactNode) => (
    <div className="bt-rules" data-stale={current ? undefined : ""}>
      <div className="bt-sides">
        <div className="bt-outcome">{outcome}</div>
        {sides}
      </div>
      {foot}
    </div>
  );
  if (!shown || !located) return frame(null);

  const { board, source } = shown;
  const live = current && !waiting;
  const reads = (next: Located) => analyze === null || analyze(next.source).ok;
  const commit = (next: Located, merge: boolean) => {
    const accepted = reads(next);
    if (accepted) onTune(next, merge);
    return accepted;
  };
  const minute = (analysis?.ok ? analysis.strategy.minute : false) ?? false;
  const bar = barUnitOf(periodIn(located) ?? "1D", minute);
  const initials = new Map(startedFrom?.params.map((param) => [keyOf(param), param.value] as const));
  const byId = new Map(located.params.map((param) => [param.id, param]));

  const paramChip = (id: number, label: string, key: string) => {
    const param = byId.get(id);
    if (!param) return <span key={key}>{label}</span>;
    const dial = { name: nameOfParam(param), value: param.value, low: param.low, high: param.high, step: stepOf(param), line: lineAtOffset(located.source, param.range.start), whole: false };
    return <NumberChip key={key} dial={dial} text={label} initial={initials.get(keyOf(param)) ?? param.value} current={live} onSet={(value, merge) => commit(setParamValue(located, id, value), merge)} />;
  };
  const literalChip = (slot: Extract<Slot, { kind: "literal" }>, value: number, label: string, key: string) => {
    const dial = { name: slot.label, value, low: slot.low, high: slot.high, step: slot.step, line: lineAtOffset(source, slot.range.start), whole: slot.whole };
    return <NumberChip key={key} dial={dial} text={label} initial={slot.initial} current={live} onSet={(next, merge) => commit(setLiteral(located, slot.range, next * slot.scale), merge)} />;
  };
  const optionsFor = (side: "buy" | "sell") => (): FillOption[] => {
    if (!analysis?.ok || !analyze) return [];
    const times = fillTimesOf(analysis.summary);
    const words = fillWords(bar);
    return (["open", "close"] as const).map((at) => {
      const buyAt = side === "buy" ? at : times.buyAt;
      const sellAt = side === "sell" ? at : times.hold?.at;
      const hold = times.hold && sellAt ? { at: sellAt, bars: Math.max(times.hold.bars, minBars(buyAt, sellAt)) } : null;
      return { value: at, label: side === "buy" ? words.buy[at] : AT_LABEL[at], next: retimed(located, { buyAt, hold }, analyze) };
    });
  };
  const render = (part: Part, key: string) => {
    if (part.kind === "text") return <span key={key}>{part.text}</span>;
    if (part.kind === "choice") return <ChoiceChip key={key} name={part.side === "buy" ? "사는 때" : "파는 때"} text={part.text} value={part.value} options={optionsFor(part.side)} disabled={!live} onChoose={(next) => onTune(next, false)} />;
    return part.slot.kind === "param" ? paramChip(part.slot.id, part.text, key) : literalChip(part.slot, part.value, part.text, key);
  };

  const remove = (next: string) => {
    const read = analyze?.(next);
    if (read?.ok) onRestructure(locate(next, read.source));
  };

  const explain = (row: ConditionRow) => {
    if (row.alone === null || !analyze) return null;
    const alone = analyze(row.alone);
    if (!alone.ok) return null;
    return SUMMARIZED.exec(alone.summary.find((line) => line.line === row.callLine)?.text ?? "")?.[1] ?? null;
  };
  const reader: CodeReader = { source, explain, onOpenCode };

  const added = (call: ExitCall) => appendStatement(located, `${call}(${EXITS.find((item) => item.call === call)!.initial})`);
  const setExit = (call: ExitCall, value: number, merge: boolean) => {
    const part = board.exits[call]?.part;
    if (part?.kind !== "number") return false;
    return commit(part.slot.kind === "param" ? setParamValue(located, part.slot.id, value) : setLiteral(located, part.slot.range, value), merge);
  };

  const unplaced = board.unplaced.length > 0 && (
    <p className="bt-rule-extra">
      <b className="bt-rule-name">그 밖의 숫자</b>
      {board.unplaced.map((id) => {
        const param = byId.get(id);
        return param ? (
          <span key={id}>
            {nameOfParam(param)} {paramChip(id, figure(param.value), `u${id}`)}
          </span>
        ) : null;
      })}
    </p>
  );
  const extra = (
    <>
      {unplaced}
      {board.approximate && <CloseBuyNotice />}
      {board.asides.length > 0 && (
        <ul className="bt-rule-asides" aria-label="전략 조건">
          {board.asides.map((line, at) => (
            <li key={at} data-line={line.line}>
              {line.head && <b className="bt-rule-name">{line.head}</b>}
              {plainText(line.parts)}
            </li>
          ))}
        </ul>
      )}
    </>
  );

  return frame(
    <>
      <div className="bt-buy-side">
        {!current && <p className="bt-stale-tag">고치기 전 전략</p>}
        <BuyConditions buy={board.buy} render={render} reader={reader} removable={(next) => live && removable.has(next)} onRemove={remove} extra={extra} leftOut={imported?.leftOut ?? NOTHING_LEFT_OUT} source={imported?.source} />
      </div>
      <ExitPicture
        note={imported?.sell}
        exits={board.exits}
        sells={board.sells}
        kept={board.kept}
        holdAt={board.holdAt}
        absent={board.absent}
        columns={columns}
        stale={stale}
        live={live}
        render={render}
        reader={reader}
        canAdd={(call) => reads(added(call))}
        onAdd={(call) => {
          const next = added(call);
          if (reads(next)) onRestructure(next);
        }}
        onSet={setExit}
      />
    </>,
  );
}
