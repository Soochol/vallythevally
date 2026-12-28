import { formatThresholdWon, isValidThresholdWon } from "../../layout/windows/tradeHighlight";
import { parseWonInput, stepWonLadder } from "../../lib/won";
import type { DropCustomValue } from "../overlay/SettingsDrop";

const parsed = (text: string): number | null => {
  const won = parseWonInput(text, { clampMin: false });
  return isValidThresholdWon(won) ? won : null;
};

export function wonCustomValue({ label, chosenWon, initialWon, editing, onCommit }: {
  readonly label: string;
  readonly chosenWon: number | null;
  readonly initialWon: number;
  readonly editing?: boolean;
  readonly onCommit: (won: number) => void;
}): DropCustomValue {
  return {
    label,
    editing,
    shown: chosenWon === null ? null : formatThresholdWon(chosenWon),
    initial: formatThresholdWon(initialWon),
    invalidHint: "1천만 원 이상으로 적어 주세요 · 예: 5000, 5천만, 0.5억",
    onCommit: (text) => {
      const won = parsed(text);
      if (won === null) return false;
      onCommit(won);
      return true;
    },
    onStep: (text, direction) => formatThresholdWon(stepWonLadder(parsed(text) ?? initialWon, direction)),
  };
}
