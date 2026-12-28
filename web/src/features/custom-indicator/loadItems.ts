import type { Period } from "../../api/generated/Period";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { KINDS } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import { kstIsoDate } from "../../lib/kst";
import { changedAtSeconds, type LibraryEntry } from "../../stores/customIndicators";
import { categoryOf, FINDER_CATEGORIES, type FinderCategory } from "../indicator-command/finderModel";
import { customConfigsOf } from "../indicator-dialog/customConfig";
import { highlight, normalizeQuery } from "../search/highlight";
import { builtinSource } from "./builtin";
import { BUILTIN_ABOUT, codableBuiltins, type BuiltinKind } from "./builtinAbout";

export interface MineItem {
  readonly type: "mine";
  readonly key: string;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly when: string;
  readonly configId: string | null;
  readonly onChart: boolean;
}

export interface BuiltinItem {
  readonly type: "builtin";
  readonly key: string;
  readonly kind: BuiltinKind;
  readonly group: FinderCategory;
  readonly name: string;
  readonly description: string;
  readonly configId: string | null;
  readonly onChart: boolean;
  readonly refused: string | null;
}

export type LoadItem = MineItem | BuiltinItem;

export interface LoadChart {
  readonly period: Period;
  readonly indicators: readonly IndicatorConfig[];
}

const dayLabel = (at: UnixSeconds): string => {
  const [, month, day] = kstIsoDate(at).split("-");
  return `${Number(month)}월 ${Number(day)}일`;
};

const matching = (query: string) => (item: LoadItem) => {
  const wanted = normalizeQuery(query);
  return wanted === "" || [item.name, item.description].some((text) => highlight(text, wanted).some((segment) => segment.match));
};

function mineItems(entries: readonly LibraryEntry[], chart: LoadChart | null): MineItem[] {
  return [...entries].sort((a, b) => changedAtSeconds(b) - changedAtSeconds(a)).map((entry) => {
    const line = customConfigsOf({ indicators: [...(chart?.indicators ?? [])] }, entry.id)[0];
    return { type: "mine", key: `mine:${entry.id}`, id: entry.id, name: entry.name, description: entry.description ?? "", when: dayLabel(changedAtSeconds(entry)), configId: line?.id ?? null, onChart: line !== undefined };
  });
}

function builtinItems(chart: LoadChart): BuiltinItem[] {
  const kinds = codableBuiltins(chart.period).sort((a, b) => FINDER_CATEGORIES.indexOf(categoryOf(a)) - FINDER_CATEGORIES.indexOf(categoryOf(b)));
  return kinds.map((kind) => {
    const drawn = chart.indicators.filter((config) => config.spec.kind === kind);
    const codable = drawn.find((config) => builtinSource(kind === "ma" ? drawn : [config], chart.period, config.id) !== null);
    return {
      type: "builtin",
      key: `builtin:${kind}`,
      kind,
      group: categoryOf(kind),
      name: KINDS[kind].label,
      description: BUILTIN_ABOUT[kind],
      configId: codable?.id ?? null,
      onChart: drawn.length > 0,
      refused: drawn.length > 0 && !codable ? "지금 설정은 코드로 열 수 없습니다" : null,
    };
  });
}

export function loadItems(entries: readonly LibraryEntry[], chart: LoadChart | null, query: string): { readonly mine: MineItem[]; readonly builtin: BuiltinItem[] } {
  const matches = matching(query);
  return { mine: mineItems(entries, chart).filter(matches), builtin: chart === null ? [] : builtinItems(chart).filter(matches) };
}
