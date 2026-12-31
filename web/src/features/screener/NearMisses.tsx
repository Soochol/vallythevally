import { useEffect, useMemo, useRef, useState } from "react";
import type { Condition } from "../../api/generated/Condition";
import type { KstDate } from "../../api/generated/KstDate";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import type { ScreenerLine } from "../../api/generated/ScreenerLine";
import type { ScreenerLineLevel } from "../../api/generated/ScreenerLineLevel";
import type { ScreenerNearRow } from "../../api/generated/ScreenerNearRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatMillionWonCompact, formatPercent, formatPrice } from "../../lib/format";
import { ChevronIcon } from "../../ui/icons";
import { PairCell, SymbolName } from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import type { MenuItem } from "../menu/Menu";
import { draftOf } from "../screen-dialog/screenForm";
import { useSymbolRowMenu } from "../watch/SymbolRowMenu";
import { conditionSentence, conditionWords } from "./conditionWords";
import { dayLineKey, useDayLines, useDayLineStore } from "./dayLines";
import { DayPicture } from "./DayPicture";
import "./screener-list.css";

const SHOWN_MAX = 100;
const EOK_MILLION = 100;

interface NearMiss {
  readonly row: ScreenerNearRow;
  readonly condition: Condition | null;
}

export interface NearText {
  readonly value: string;
  readonly need: string;
}

const sentenceOf = (condition: Condition): string => conditionSentence(conditionWords(draftOf({ id: "", name: "", markets: [], exclude: [], conditions: [condition] }).conditions[0]!));
const eok = (million: number) => `${(million / EOK_MILLION).toLocaleString("ko-KR", { maximumFractionDigits: million < 10 * EOK_MILLION ? 1 : 0 })}억`;

export function nearText({ row, condition }: NearMiss, line: Pick<ScreenerLine, "level"> | null): NearText {
  const price = formatPrice(row.close, false);
  if (condition === null) return { value: price, need: "묶은 조건" };
  const need = sentenceOf(condition);
  if (condition.kind === "change" && condition.back === 1 && condition.period === "D" && row.changeRate !== null) return { value: formatPercent(row.changeRate), need: `기준 ${need.replace(/^등락률 /, "")}` };
  if (condition.kind === "value_range" && condition.field === "traded_value" && row.tradedMillionWon !== undefined) return { value: eok(row.tradedMillionWon), need: `기준 ${need.replace(/^거래대금 /, "")}` };
  if (condition.kind === "new_high" && line?.level) return { value: formatPercent((row.close / line.level - 1) * 100), need: `기준 ${formatPrice(line.level, false)}` };
  return { value: price, need };
}

export function nearMisses(funnel: ScreenerFunnel, screen: Screen): readonly NearMiss[] {
  return funnel.steps
    .flatMap((step) => step.near.map((row) => ({ row, condition: step.first === step.last ? screen.conditions[step.first] ?? null : null })))
    .sort((a, b) => (b.row.tradedMillionWon ?? 0) - (a.row.tradedMillionWon ?? 0));
}

export function nearCount(funnel: ScreenerFunnel): number {
  const all = funnel.steps.at(-1)?.count ?? 0;
  return funnel.steps.reduce((sum, step) => sum + (step.without === null ? 0 : Math.max(0, step.without - all)), 0);
}

export interface NearMissesProps {
  readonly funnel: ScreenerFunnel;
  readonly screen: Screen;
  readonly asOf: KstDate;
  readonly level: ScreenerLineLevel | null;
  readonly selected: SymbolCode | null;
  onSelect(code: SymbolCode): void;
  menuOf(code: SymbolCode, name: string): readonly MenuItem[];
}

function NearRow({ near, asOf, level, active, menu, onSelect }: { near: NearMiss; asOf: KstDate; level: ScreenerLineLevel | null; active: boolean; menu: object; onSelect(code: SymbolCode): void }) {
  const { row } = near;
  const line = useDayLineStore((s) => s.lines[dayLineKey(row.symbol, asOf, level)] ?? null);
  const text = nearText(near, line);
  return (
    <li>
      <button type="button" data-chart-control data-near-code={row.symbol} data-active={active || undefined} className="near-row" onClick={() => onSelect(row.symbol)} {...menu}>
        <SymbolMark code={row.symbol} name={row.name} />
        <PairCell top={<SymbolName name={row.name} />} bottom={row.tradedMillionWon === undefined ? "—" : formatMillionWonCompact(row.tradedMillionWon)} />
        <DayPicture row={{ ...row, day: asOf }} level={level} dim />
        <span className="near-value"><b>{text.value}</b><small data-hover-tooltip title={text.need}>{text.need}</small></span>
      </button>
    </li>
  );
}

function NearRows({ funnel, screen, asOf, level, selected, onSelect, menuOf }: NearMissesProps) {
  const list = useRef<HTMLUListElement>(null);
  const { rowMenuOf, rowMenu } = useSymbolRowMenu(list, menuOf);
  const rows = useMemo(() => nearMisses(funnel, screen).slice(0, SHOWN_MAX), [funnel, screen]);
  useDayLines(useMemo(() => rows.map(({ row }) => ({ symbol: row.symbol, day: asOf })), [rows, asOf]), level, true);
  return (
    <>
      <ul ref={list}>
        {rows.map((near) => (
          <NearRow key={near.row.symbol} near={near} asOf={asOf} level={level} active={near.row.symbol === selected} menu={rowMenuOf({ code: near.row.symbol, name: near.row.name })} onSelect={onSelect} />
        ))}
      </ul>
      {rowMenu}
    </>
  );
}

export function NearMisses(props: NearMissesProps) {
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  useEffect(() => { if (open) section.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const count = nearCount(props.funnel);
  if (count === 0) return null;
  return (
    <section ref={section} aria-label="한 조건만 모자란 종목" className="near" data-open={open || undefined}>
      <button type="button" data-chart-control aria-expanded={open} className="near-toggle" onClick={() => setOpen(!open)}>
        한 조건만 모자란 종목<b>{count.toLocaleString("ko-KR")}</b><ChevronIcon />
      </button>
      {open && <NearRows {...props} />}
    </section>
  );
}
