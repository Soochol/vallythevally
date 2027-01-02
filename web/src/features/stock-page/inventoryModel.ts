import type { CompanyInventory } from "../../api/generated/CompanyInventory";
import type { InventoryParts } from "../../api/generated/InventoryParts";
import { toward } from "../../lib/josa";
import { formatSignedWon } from "../symbol-card/symbolCardModel";

export const INVENTORY_PARTS = [
  { key: "finished", name: "완제품" },
  { key: "inProgress", name: "반제품·재공품" },
  { key: "materials", name: "원재료·저장품" },
  { key: "other", name: "그 밖" },
] as const satisfies readonly { readonly key: keyof InventoryParts; readonly name: string }[];

export const WHOLE_COMPANY = "whole";

export interface InventoryQuarter {
  readonly year: number;
  readonly quarter: number;
  readonly parts: InventoryParts;
}

const periodOrder = (a: CompanyInventory, b: CompanyInventory) => a.year - b.year || a.quarter - b.quarter;

const segmentKey = (name: string): string => {
  const joined = name.replaceAll(/\s/g, "");
  return joined.replace(/(사업)?부문$|사업부$/, "") || joined;
};

const keyedSegments = (segments: CompanyInventory["segments"]) => {
  const keys = segments.map(({ name }) => segmentKey(name));
  return segments.map((segment, index) => {
    const key = keys[index]!;
    const isShared = keys.indexOf(key) !== keys.lastIndexOf(key);
    return { ...segment, key: isShared ? segment.name.replaceAll(/\s/g, "") : key };
  });
};

export const inventoryTotal = (parts: InventoryParts): number => INVENTORY_PARTS.reduce((sum, { key }) => sum + parts[key], 0);

export function segmentChoices(inventories: readonly CompanyInventory[]): readonly { readonly value: string; readonly label: string }[] {
  const segments = inventories.toSorted(periodOrder).at(-1)?.segments ?? [];
  return segments.length === 0 ? [] : [{ value: WHOLE_COMPANY, label: "회사 전체" }, ...keyedSegments(segments).map(({ key, name }) => ({ value: key, label: name }))];
}

export function inventoryQuarters(inventories: readonly CompanyInventory[], segment: string): readonly InventoryQuarter[] {
  return inventories.toSorted(periodOrder).flatMap(({ year, quarter, whole, segments }) => {
    const parts = segment === WHOLE_COMPANY ? whole : keyedSegments(segments).find(({ key }) => key === segment)?.parts;
    return parts === undefined ? [] : [{ year, quarter, parts }];
  });
}

export const shownParts = (quarters: readonly InventoryQuarter[]) => INVENTORY_PARTS.filter(({ key }) => quarters.some(({ parts }) => parts[key] !== 0));

export function inventoryNote(quarters: readonly InventoryQuarter[]): string {
  const isReduced = (quarters.at(-1)?.parts.other ?? 0) < 0;
  return `${isReduced ? "'그 밖'은 빼는 금액이라 막대에는 없습니다. " : ""}${changeNote(quarters)}`;
}

function changeNote(quarters: readonly InventoryQuarter[]): string {
  const last = quarters.at(-1);
  const before = last === undefined ? undefined : quarters.find(({ year, quarter }) => year === last.year - 1 && quarter === last.quarter);
  if (last === undefined || before === undefined) return "재고가 늘거나 준 까닭은 이 숫자만으로 알 수 없습니다";
  const [from, to] = [inventoryTotal(before.parts), inventoryTotal(last.parts)];
  const [fromText, toText] = [formatSignedWon(from), formatSignedWon(to)];
  if (fromText === toText) return `1년 전과 같은 ${toText}입니다. 재고가 늘거나 준 까닭은 이 숫자만으로 알 수 없습니다`;
  const isMore = to > from;
  const changes = INVENTORY_PARTS.map(({ key, name }) => ({ name, change: (last.parts[key] - before.parts[key]) * (isMore ? 1 : -1) }));
  const largest = changes.reduce((most, part) => (part.change > most.change ? part : most));
  const reason = isMore ? "재고가 늘었다고 안 팔린 것은 아니며, 늘어난" : "재고가 줄었다고 잘 팔린 것은 아니며, 줄어든";
  return `1년 전 ${fromText}에서 ${toward(toText)} ${isMore ? "늘었습니다" : "줄었습니다"}. 가장 많이 ${isMore ? "는" : "준"} 것은 ${largest.name}입니다. ${reason} 까닭은 이 숫자만으로 알 수 없습니다`;
}
