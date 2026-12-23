import { useRef, useState } from "react";
import { Menu, type MenuItem } from "../../menu/Menu";
import { toneClass } from "../journalEngine";
import type { RuleSpec } from "./ruleModel";
import { effectText, ruleSentence } from "./ruleText";
import type { RuleSuggestionGroup } from "./ruleSuggestions";
import type { RuleRun } from "./useRuleSimulation";

interface Props {
  readonly groups: readonly RuleSuggestionGroup[];
  readonly run: (specs: readonly RuleSpec[]) => RuleRun;
  readonly symbolName: (code: string) => string;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAdd: (spec: RuleSpec) => void;
}

function Preview({ result }: { result: RuleRun }) {
  if (result.pendingCount > 0) return <span className="jrn-rule-preview">계산 중</span>;
  return <b className={`jrn-rule-preview jrn-${toneClass(result.difference) || "flat"}`}>{effectText(result.difference)}</b>;
}

export function RuleAddMenu({ groups, run, symbolName, open, disabled, onOpenChange, onAdd }: Props) {
  const root = useRef<HTMLSpanElement>(null);
  const [picked, setPicked] = useState(false);
  const items: MenuItem[] = !open
    ? []
    : groups.map((group) => ({
        kind: "group",
        label: group.label,
        labelShown: true,
        items: group.specs.map((spec) => ({
          kind: "action",
          label: ruleSentence(spec, symbolName),
          meta: <Preview result={run([spec])} />,
          onSelect: () => {
            setPicked(true);
            onAdd(spec);
          },
        })),
      }));
  return (
    <span ref={root} className="jrn-rule-add">
      <button
        type="button"
        className="btn"
        data-testid="journal-rule-add"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setPicked(false);
          onOpenChange(!open);
        }}
      >
        규칙 추가
      </button>
      {open && (
        <Menu
          label="넣을 규칙"
          root={root}
          items={items}
          restoreFocus={!picked}
          frame={{ title: "넣을 규칙", aside: "이 기간 손익이 달라지는 금액" }}
          className="jrn-rule-menu"
          onClose={() => onOpenChange(false)}
        />
      )}
    </span>
  );
}
