import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect } from "react";
import { dayText, plainWon } from "./etfText";
import type { DayFlow } from "./moneyRiver";

const PLAY_STEP_MS = 850;
const TALLEST_BAR = 26;
const STEP_OF_KEY: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

const shortDay = (date: string): string => `${Number(date.slice(5, 7))}.${Number(date.slice(8))}`;

export function FlowDays({ days, spanDays, selected, playing, onSelect, onPlaying }: { days: readonly DayFlow[]; spanDays: number; selected: number; playing: boolean; onSelect: (index: number) => void; onPlaying: (playing: boolean) => void }) {
  const last = days.length - 1;
  const largest = Math.max(1, ...days.flatMap((day) => [day.inWon, day.outWon]));
  const sizeOf = (won: number) => Math.sqrt(won / largest) * TALLEST_BAR;
  const shown = days[selected]!;

  useEffect(() => {
    if (!playing) return;
    if (selected >= last) {
      onPlaying(false);
      return;
    }
    const timer = setTimeout(() => onSelect(selected + 1), PLAY_STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, selected, last, onSelect, onPlaying]);

  const choose = (index: number) => {
    onPlaying(false);
    onSelect(Math.max(0, Math.min(last, index)));
  };
  const chooseAt = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    choose(Math.floor(((event.clientX - box.left) / box.width) * days.length));
  };

  return (
    <div className="eb-river-days">
      <div
        className="eb-river-strip"
        role="slider"
        tabIndex={0}
        aria-label="자금을 볼 마지막 날"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={selected}
        aria-valuetext={`${dayText(shown.date)}, 들어온 돈 ${plainWon(shown.inWon)}, 나간 돈 ${plainWon(shown.outWon)}`}
        style={{ "--eb-day-count": days.length } as CSSProperties}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          chooseAt(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons !== 0) chooseAt(event);
        }}
        onKeyDown={(event: KeyboardEvent) => {
          const step = STEP_OF_KEY[event.key];
          if (step === undefined) return;
          event.preventDefault();
          choose(selected + step);
        }}
      >
        {days.map((day, index) => (
          <span key={day.date} data-on={index <= selected && index > selected - spanDays}>
            <i style={{ height: sizeOf(day.inWon) }} />
            <u style={{ height: sizeOf(day.outWon) }} />
            <small>{shortDay(day.date)}</small>
          </span>
        ))}
      </div>
      <button
        type="button"
        className="btn"
        disabled={last === 0}
        onClick={() => {
          if (!playing && selected === last) onSelect(0);
          onPlaying(!playing);
        }}
      >
        {playing ? "멈추기" : `${days.length}일 재생`}
      </button>
    </div>
  );
}
