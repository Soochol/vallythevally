import { type ReactNode, useId, useRef, useState } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import { RANKING_NAME, type RankingKind } from "../../layout/windows/rankingKinds";
import { useMarketSource } from "../../stores/kiwoomLink";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { choiceOn, FEED_CHOICE_TOOLTIP, managedExcludable } from "../status/marketFeed";
import { changeRankingKind, type Condition, conditionsOf, headConditions, isOwnCondition, needsOwnChoice, RANKING_CATEGORIES } from "./rankingChoices";

interface Props {
  readonly ranking: Ranking;
  onChange(next: Ranking): void;
}

export function RankingPicker({ ranking, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const conditions = headConditions(ranking).join(" · ");
  const pick = (kind: RankingKind) => {
    const next = changeRankingKind(ranking, kind);
    onChange(next);
    if (!needsOwnChoice(next)) setOpen(false);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="rk-pick"
        aria-label={`순위 고르기: ${RANKING_NAME[ranking.kind]}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>{RANKING_NAME[ranking.kind]}</span>
        <ChevronIcon size={10} />
      </button>
      {conditions !== "" && <span className="rk-pick-conditions" data-testid="ranking-conditions" title={conditions}>{conditions}</span>}
      {open && (
        <Popover anchor={button} role="dialog" aria-label="순위 고르기" data-chart-control="" solid onClose={() => setOpen(false)} className="rk-picker">
          <PopoverFrame>
            <div role="radiogroup" aria-label="순위 종류">
              {RANKING_CATEGORIES.map((category) => (
                <PickLine key={category.id} label={category.name}>
                  {category.kinds.map((kind) => <Pill key={kind} role="radio" chosen={kind === ranking.kind} onClick={() => pick(kind)}>{RANKING_NAME[kind]}</Pill>)}
                </PickLine>
              ))}
            </div>
            <hr className="rk-picker-line" />
            <Conditions ranking={ranking} onChange={onChange} />
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

function PickLine({ label, group, children }: { readonly label: string; readonly group?: { readonly role: "radiogroup" | "group"; readonly name: string }; readonly children: ReactNode }) {
  const labelId = useId();
  return (
    <div className="rk-pick-line" role={group?.role ?? "group"} aria-label={group?.name} aria-labelledby={group === undefined ? labelId : undefined}>
      <span id={labelId}>{label}</span>
      <div>{children}</div>
    </div>
  );
}

interface PillProps {
  readonly role: "radio" | "switch";
  readonly chosen: boolean;
  readonly label?: string;
  readonly refused?: boolean;
  onClick(): void;
  readonly children: ReactNode;
}

function Pill({ role, chosen, label, refused = false, onClick, children }: PillProps) {
  return (
    <button type="button" role={role} className="rk-pill" aria-checked={chosen} aria-label={label} disabled={refused} title={refused ? FEED_CHOICE_TOOLTIP : undefined} onClick={onClick}>
      {children}
    </button>
  );
}

function Conditions({ ranking, onChange }: Props) {
  const source = useMarketSource();
  const conditions = conditionsOf(ranking);
  const own = conditions.filter(isOwnCondition);
  const common = conditions.filter((condition) => !isOwnCondition(condition));
  const excluded = common.flatMap((condition) => (condition.type === "toggle" ? condition : []));
  const line = (condition: Condition) => (condition.type === "choice" ? (
    <PickLine key={condition.id} label={condition.label} group={{ role: "radiogroup", name: `순위 ${condition.label}` }}>
      {condition.options.map((option) => (
        <Pill key={option.value} role="radio" chosen={option.value === condition.value} refused={!choiceOn(source, ranking, condition.id, option.value)} onClick={() => onChange(condition.set(option.value))}>{option.label}</Pill>
      ))}
    </PickLine>
  ) : (
    <PickLine key={condition.id} label="상·하한가">
      <Pill role="switch" chosen={condition.on} label={condition.label} onClick={() => onChange(condition.set(!condition.on))}>포함</Pill>
    </PickLine>
  ));
  return (
    <>
      {own.map(line)}
      {common.filter((condition) => condition.type === "choice").map(line)}
      <PickLine label="빼기">
        {excluded.map((condition) => (
          <Pill key={condition.id} role="switch" chosen={condition.on} label={condition.label} refused={condition.id === "excludeManaged" && !managedExcludable(source, ranking.kind)} onClick={() => onChange(condition.set(!condition.on))}>
            {condition.label.replace(/ 빼기$/, "")}
          </Pill>
        ))}
      </PickLine>
    </>
  );
}
