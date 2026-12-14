import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MIN_WON_INPUT, parseWonInput, stepWonLadder } from "../../lib/won";
import { formatThresholdWon } from "../../layout/windows/tradeHighlight";
import { useLayerEscape } from "../../ui/Popover";

interface Props {
  readonly value: number;
  readonly label: string;
  readonly disabled?: boolean;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onCommit: (won: number) => void;
}

export function WonThresholdInput({ value, label, disabled = false, inputRef, onCommit }: Props) {
  const localRef = useRef<HTMLInputElement>(null);
  const resolvedRef = inputRef ?? localRef;
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const valueOnFocus = useRef(value);
  const pendingSelect = useRef(false);

  useLayoutEffect(() => {
    if (!pendingSelect.current) return;
    pendingSelect.current = false;
    resolvedRef.current?.select();
  });

  useLayerEscape(draft !== null, () => {
    setDraft(null);
    setInvalid(false);
    onCommit(valueOnFocus.current);
  });

  const parsedDraft = draft === null ? null : parseWonInput(draft, { clampMin: false });
  const shownWon = parsedDraft ?? value;

  return (
    <div className="ts-in-wrap">
      <div className="ts-in">
        <input
          ref={resolvedRef}
          type="text"
          inputMode="text"
          aria-label={label}
          aria-invalid={invalid ? "true" : undefined}
          disabled={disabled}
          value={draft ?? formatThresholdWon(value)}
          onFocus={() => {
            valueOnFocus.current = value;
          }}
          onChange={(event) => {
            const raw = event.target.value;
            setDraft(raw);
            const parsed = parseWonInput(raw, { clampMin: false });
            if (parsed !== null && parsed >= MIN_WON_INPUT) {
              setInvalid(false);
              onCommit(parsed);
              return;
            }
            setInvalid(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              const base = parsedDraft !== null && parsedDraft >= MIN_WON_INPUT ? parsedDraft : value;
              const next = stepWonLadder(base, event.key === "ArrowUp" ? 1 : -1);
              valueOnFocus.current = next;
              setDraft(null);
              setInvalid(false);
              onCommit(next);
              pendingSelect.current = true;
              return;
            }
            if (event.key === "Enter") {
              if (!invalid) {
                valueOnFocus.current = parsedDraft !== null && parsedDraft >= MIN_WON_INPUT ? parsedDraft : value;
                setDraft(null);
              }
              return;
            }
          }}
          onBlur={() => {
            setDraft(null);
            setInvalid(false);
          }}
        />
        <span className="ts-in-unit">원 이상</span>
      </div>
      <p className={invalid ? "ts-help is-bad" : "ts-help"}>
        {invalid
          ? "1천만 원 이상으로 적어 주세요 · 예: 5000, 5천만, 0.5억"
          : `= ${shownWon.toLocaleString("ko-KR")}원 · ↑↓ 한 단계`}
      </p>
    </div>
  );
}
