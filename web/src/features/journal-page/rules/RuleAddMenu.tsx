import { useRef, useState } from "react";
import { Menu, type MenuItem } from "../../menu/Menu";
import type { FoundRules, RuleFinding } from "./ruleFinder";
import { RULE_GROUPS, type JournalRule, type RuleSpec } from "./ruleModel";
import { effectText, ruleValue, type SymbolName } from "./ruleText";

interface Props {
  readonly rules: readonly JournalRule[];
  readonly found: FoundRules | null;
  readonly symbolName: SymbolName;
  readonly disabled: boolean;
  readonly onAdd: (spec: RuleSpec) => void;
}

function FoundValue({ finding, symbolName }: { finding: RuleFinding; symbolName: SymbolName }) {
  const { spec, difference } = finding.trials[finding.best]!;
  return (
    <span className="jrn-rule-preview">
      {ruleValue(spec, symbolName)}
      <b className="jrn-up">{effectText(difference)}</b>
    </span>
  );
}

export function RuleAddMenu({ rules, found, symbolName, disabled, onAdd }: Props) {
  const root = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(false);
  const items: readonly MenuItem[] = RULE_GROUPS.map((group) => ({
    kind: "group",
    label: group.label,
    labelShown: true,
    items: group.kinds.map(({ kind, label, start }) => {
      const added = kind !== "hours" && rules.some((rule) => rule.kind === kind);
      const finding = found?.findings.find((each) => each.kind === kind && each.clear);
      return {
        kind: "action",
        label,
        disabled: added,
        meta: added ? <span className="jrn-rule-preview">추가함</span> : finding && <FoundValue finding={finding} symbolName={symbolName} />,
        onSelect: () => {
          setPicked(true);
          onAdd(finding === undefined ? start : finding.trials[finding.best]!.spec);
        },
      };
    }),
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
          setOpen(!open);
        }}
      >
        ＋ 규칙 추가
      </button>
      {open && (
        <Menu
          label="넣을 규칙"
          root={root}
          items={items}
          restoreFocus={!picked}
          frame={{ title: "넣을 규칙", aside: found === null ? "맞는 값 찾는 중" : "이 기간에 맞는 값" }}
          className="jrn-rule-menu"
          onClose={() => setOpen(false)}
        />
      )}
    </span>
  );
}
