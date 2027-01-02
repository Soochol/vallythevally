import type { Condition } from "../../api/generated/Condition";
import type { WindowId } from "../../layout/kinds";
import { type ConditionLink, useConditionLink } from "../../stores/conditionLink";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useIsVisitor } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { openLoginPrompt } from "../../stores/visitorGate";
import type { ScriptSpan } from "../../wasm/script/script.js";
import { openIndicatorCode } from "./indicatorCodeLink";

export const LOGIN_FOR_CODE = "로그인하면 코드로 조건을 만들 수 있습니다";

type ReplacedLine = NonNullable<ConditionLink["replaces"]>;

export interface LineCode {
  readonly openedLine: number | null;
  readonly pending: boolean;
  open(indicatorId: string, line: number, reveal?: ScriptSpan): void;
  openBlank(line: ReplacedLine): void;
  openBase(line: number, number: number, condition: Condition, name: string): void;
  readonly copiedLine: number | null;
  settled(): void;
  create(): void;
  readonly resume: (() => void) | null;
}

export function useConditionCode(window: WindowId | null, screen: string): LineCode | undefined {
  const link = useConditionLink((s) => (s.link?.window === window && s.link.screen === screen ? s.link : null));
  const shelved = useConditionLink((s) => (s.shelved?.window === window && s.shelved.screen === screen ? s.shelved : null));
  const kept = useCustomIndicators((s) => s.entries.some((entry) => entry.id === shelved?.indicatorId));
  const visitor = useIsVisitor();
  const flashed = useConditionLink((s) => (s.flash?.window === window && s.flash.screen === screen ? s.flash.line : null));
  if (window === null) return undefined;
  const openLinked = (indicatorId: string | null, linked: string, line: number | null, { reveal, replaces }: { reveal?: ScriptSpan; replaces?: ReplacedLine } = {}) =>
    openIndicatorCode({ indicatorId, window, reveal, link: { window, screen, indicatorId: linked, line, created: line === null && replaces === undefined, ...(replaces === undefined ? {} : { replaces }) } });
  const openWritable = (replaces?: ReplacedLine) => {
    if (visitor) {
      openLoginPrompt();
      useSelectionStore.getState().showToast(LOGIN_FOR_CODE);
      return;
    }
    openLinked(null, crypto.randomUUID(), null, { replaces });
  };
  return {
    openedLine: link?.line ?? null,
    pending: link !== null && link.line === null,
    copiedLine: flashed,
    settled: () => useConditionLink.setState({ flash: null }),
    open: (indicatorId, line, reveal) => openLinked(indicatorId, indicatorId, line, { reveal }),
    openBlank: openWritable,
    openBase: (line, number, condition, name) => {
      if (link?.base && link.base.phase !== "made" && link.line === line) return;
      const indicatorId = crypto.randomUUID();
      openIndicatorCode({ indicatorId: null, window, base: { condition, name }, link: { window, screen, indicatorId, line, created: false, base: { condition, number, phase: "untouched" } } });
    },
    create: () => openWritable(),
    resume: shelved && kept && link === null ? () => openLinked(shelved.indicatorId, shelved.indicatorId, null, { replaces: shelved.replaces }) : null,
  };
}
