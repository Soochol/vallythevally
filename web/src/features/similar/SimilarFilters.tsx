import { useRef, useState } from "react";
import type { ExcludeKind } from "../../api/generated/ExcludeKind";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import { EXCLUDE_LABEL, excludedInOrder } from "../../lib/screener";
import { countNonDefaultDetailFilters, DEFAULT_SIMILAR_FILTERS } from "../../stores/similarExplain";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropChoice, DropDivider, DropPills, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { excludesIn } from "../screen-dialog/screenForm";
import { TextButton } from "../ui/WindowRows";
import type { FilterPatch } from "./conditionPeek";

interface ConditionChoice {
  readonly id: string;
  readonly label: string;
  readonly patch: FilterPatch;
}

interface Condition {
  readonly testId: string;
  readonly label: string;
  readonly choices: readonly ConditionChoice[];
}

const sameOrAny = (testId: string, label: string, any: FilterPatch, same: FilterPatch): Condition => ({
  testId,
  label,
  choices: [
    { id: "off", label: "상관없음", patch: any },
    { id: "same", label: "같게", patch: same },
  ],
});

const CONDITION_GROUPS: readonly (readonly Condition[])[] = [
  [
    sameOrAny("similar-align", "이동평균 순서", { align: false }, { align: true }),
    sameOrAny("similar-pos", "봉마다 이평 위아래", { pos: false }, { pos: true }),
    sameOrAny("similar-barpos", "마지막 봉 위치", { barPosition: false }, { barPosition: true }),
    sameOrAny("similar-slope", "20일선 방향", { slope: "off" }, { slope: "same" }),
    sameOrAny("similar-slope60", "60일선 방향", { slope60: false }, { slope60: true }),
  ],
  [
    {
      testId: "similar-dir",
      label: "봉 색",
      choices: [
        { id: "any", label: "상관없음", patch: { dir: "any" } },
        { id: "most", label: "80% 이상", patch: { dir: "most" } },
        { id: "all", label: "모두 같게", patch: { dir: "all" } },
      ],
    },
    {
      testId: "similar-dtw",
      label: "길이",
      choices: [
        { id: "on", label: "한두 봉 달라도", patch: { dtw: true } },
        { id: "off", label: "똑같이", patch: { dtw: false } },
      ],
    },
    {
      testId: "similar-vol",
      label: "거래량",
      choices: [
        { id: "off", label: "상관없음", patch: { vol: "off" } },
        { id: "similar", label: "비슷하게", patch: { vol: "similar" } },
        { id: "spike", label: "급증 같게", patch: { vol: "spike" } },
      ],
    },
  ],
  [
    {
      testId: "similar-period",
      label: "기간",
      choices: [
        { id: "1y", label: "1년", patch: { period: "1y" } },
        { id: "2y", label: "2년", patch: { period: "2y" } },
        { id: "3y", label: "3년", patch: { period: "3y" } },
        { id: "5y", label: "5년", patch: { period: "5y" } },
      ],
    },
    {
      testId: "similar-scope",
      label: "어디서",
      choices: [
        { id: "all", label: "전 종목", patch: { scope: "all" } },
        { id: "market", label: "같은 시장", patch: { scope: "market" } },
        { id: "self", label: "이 종목만", patch: { scope: "self" } },
      ],
    },
    {
      testId: "similar-same-dates",
      label: "같은 날짜",
      choices: [
        { id: "off", label: "빼기", patch: { sameDates: false } },
        { id: "on", label: "넣기", patch: { sameDates: true } },
      ],
    },
  ],
];

const holds = (filters: SimilarWindowFilters, patch: FilterPatch) =>
  (Object.keys(patch) as (keyof SimilarWindowFilters)[]).every((key) => (filters[key] ?? DEFAULT_SIMILAR_FILTERS[key]) === patch[key]);

const STOCK_KINDS = excludesIn("kind");

function toggledExclude(excluded: readonly ExcludeKind[], kind: ExcludeKind, on: boolean): FilterPatch {
  const others = excluded.filter((held) => held !== kind);
  return { exclude: excludedInOrder(on ? [...others, kind] : others) };
}

function countChanged(filters: SimilarWindowFilters): number {
  const toggles = (["align", "pos", "dtw"] as const).filter((key) => filters[key] !== DEFAULT_SIMILAR_FILTERS[key]);
  return countNonDefaultDetailFilters(filters) + toggles.length;
}

interface SimilarFiltersProps {
  readonly filters: SimilarWindowFilters;
  readonly searchedWithout: readonly ExcludeKind[];
  readonly onPeek: (patch: FilterPatch | null) => void;
  readonly onChange: (patch: FilterPatch) => void;
}

export function SimilarFilters({ filters, searchedWithout, onPeek, onChange }: SimilarFiltersProps) {
  const excluded = filters.exclude ?? searchedWithout;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const changed = countChanged(filters);

  const close = () => {
    onPeek(null);
    setOpen(false);
  };

  return (
    <>
      <TextButton
        ref={trigger}
        className="sim-head-text"
        data-testid="similar-detail-toggle"
        aria-haspopup="dialog"
        expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        조건{changed > 0 && <span data-testid="similar-detail-badge">{changed}</span>}
      </TextButton>
      {open && (
        <SettingsDrop anchor={trigger} label="찾는 조건" testId="similar-detail-panel" onClose={close}>
          <div className="sim-conditions">
            {CONDITION_GROUPS.map((group, index) => (
              <div key={group[0]!.testId}>
                {index > 0 && <DropDivider />}
                {group.map(({ testId, label, choices }) => (
                  <DropRow key={testId} label={label}>
                    <DropChoice
                      label={label}
                      value={choices.find((choice) => holds(filters, choice.patch))?.id ?? null}
                      options={choices.map((choice) => ({ value: choice.id, label: choice.label, testId: `${testId}-${choice.id}` }))}
                      onPeek={(id) => onPeek(choices.find((choice) => choice.id === id)?.patch ?? null)}
                      onChange={(id) => {
                        const next = choices.find((choice) => choice.id === id);
                        if (next && !holds(filters, next.patch)) onChange(next.patch);
                      }}
                    />
                  </DropRow>
                ))}
              </div>
            ))}
            <DropRow label="제외" name="제외할 종류">
              <DropPills>
                {STOCK_KINDS.map((kind) => (
                  <PopToggle
                    key={kind}
                    label={EXCLUDE_LABEL[kind]}
                    ariaLabel={`${EXCLUDE_LABEL[kind]} 제외`}
                    checked={excluded.includes(kind)}
                    disabled={filters.scope === "self"}
                    onChange={(on) => onChange(toggledExclude(excluded, kind, on))}
                  />
                ))}
              </DropPills>
            </DropRow>
          </div>
        </SettingsDrop>
      )}
    </>
  );
}