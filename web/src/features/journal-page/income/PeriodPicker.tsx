import { type FocusEvent, type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { DayRange } from "../../../journal/realizedSales";
import { Popover } from "../../../ui/Popover";
import { PopoverFrame } from "../../overlay/PopoverFrame";
import { dayText, middleYear, monthCells, monthRange, parseDayText, periodPresets, yearRange } from "./incomeModel";

interface Props {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly picked: DayRange | null;
  readonly shown: DayRange;
  readonly first: string;
  readonly today: string;
  readonly onChange: (range: DayRange) => void;
  readonly onClose: () => void;
}

type Edge = "start" | "end";

const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"] as const;
const MONTHS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"] as const;
const ordered = (left: string, right: string): DayRange => (left <= right ? [left, right] : [right, left]);
const sameRange = (left: DayRange | null, right: DayRange): boolean => left !== null && left[0] === right[0] && left[1] === right[1];
const yearOf = (text: string): number => Number(text.slice(0, 4));
const monthOf = (text: string): number => Number(text.slice(5, 7));
const besideMonth = (month: string, dir: -1 | 1): string => new Date(Date.UTC(yearOf(month), monthOf(month) - 1 + dir, 1)).toISOString().slice(0, 7);

function mark(each: string, [from, to]: DayRange): string | undefined {
  if (each < from || each > to) return undefined;
  if (from === to) return "only";
  if (each === from) return "start";
  return each === to ? "end" : "inside";
}

export function PeriodPicker({ anchor, picked, shown, first, today, onChange, onClose }: Props) {
  const [year, setYear] = useState(() => middleYear(shown));
  const [edge, setEdge] = useState<Edge | null>(null);
  const [month, setMonth] = useState("");
  const [jumping, setJumping] = useState(false);
  const [drag, setDrag] = useState<DayRange | null>(null);
  const [firstMonth, setFirstMonth] = useState<string | null>(null);
  const [pointed, setPointed] = useState<string | null>(null);
  const [wrong, setWrong] = useState<Edge | null>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const yearButton = useRef<HTMLButtonElement>(null);
  const monthMode = edge === null || jumping;
  const shownMonths: DayRange = drag !== null && (drag[0] !== drag[1] || firstMonth === null)
    ? ordered(...drag)
    : firstMonth !== null
      ? ordered(firstMonth, pointed ?? firstMonth)
      : [shown[0].slice(0, 7), shown[1].slice(0, 7)];
  const shownDays: DayRange = edge === "end" && pointed !== null ? ordered(shown[0], pointed) : shown;

  const choose = (range: DayRange) => {
    onChange(range);
    onClose();
  };
  const daysOfMonths = ([from, to]: DayRange): DayRange => [monthRange(yearOf(from), monthOf(from), first, today)[0], monthRange(yearOf(to), monthOf(to), first, today)[1]];
  const pressMonth = (pressed: string) => {
    if (edge !== null) {
      setMonth(pressed);
      setJumping(false);
      setPointed(null);
    } else if (firstMonth !== null) choose(daysOfMonths(ordered(firstMonth, pressed)));
    else {
      setFirstMonth(pressed);
      onChange(daysOfMonths([pressed, pressed]));
    }
  };
  const drop = useRef(() => {});
  drop.current = () => {
    if (drag === null) return;
    setDrag(null);
    if (drag[0] === drag[1]) pressMonth(drag[0]);
    else choose(daysOfMonths(ordered(...drag)));
  };
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const release = () => drop.current();
    const cancel = () => setDrag(null);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragging]);

  useEffect(() => {
    const target = edge === null ? yearButton.current : edge === "start" ? startInput.current : endInput.current;
    if (target === null || target === document.activeElement) return;
    if (edge === null && target.closest(".jrn-period")?.contains(document.activeElement)) return;
    target.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement) target.select();
  }, [edge]);

  const asking = firstMonth !== null ? "다른 달을 누르면 그 사이가 모두 골라집니다" : edge === null ? "시작하는 달을 누르세요" : `${edge === "start" ? "시작하는" : "끝나는"} ${jumping ? "달" : "날"}을 누르세요`;

  const open = (next: Edge) => {
    if (edge === next) return;
    setEdge(next);
    setJumping(false);
    setFirstMonth(null);
    setPointed(null);
    setMonth(shown[next === "start" ? 0 : 1].slice(0, 7));
  };
  const place = (day: string) => {
    setWrong(null);
    if (edge === "end") {
      if (startInput.current !== null && parseDayText(startInput.current.value, first, today) === null) {
        open("start");
        return setWrong("start");
      }
      return choose(ordered(shown[0], day));
    }
    onChange([day, day > shown[1] ? day : shown[1]]);
    setEdge("end");
    setMonth(day.slice(0, 7));
    setPointed(null);
  };
  const leave = (event: FocusEvent<HTMLInputElement>, left: Edge, before: string) => {
    if (event.currentTarget.value === dayText(before)) return;
    const day = parseDayText(event.currentTarget.value, first, today);
    if (day === null) return setWrong(left);
    if (left === "end") return onChange(ordered(shown[0], day));
    onChange([day, day > shown[1] ? day : shown[1]]);
    if (event.relatedTarget !== endInput.current) return;
    setEdge("end");
    setMonth(day.slice(0, 7));
  };
  const type = (event: KeyboardEvent<HTMLInputElement>, typed: Edge, before: string) => {
    if (event.key === "Escape") event.currentTarget.value = dayText(before);
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (edge !== typed) return open(typed);
    const day = parseDayText(event.currentTarget.value, first, today);
    if (day === null) setWrong(typed);
    else place(day);
  };
  const dateInput = (which: Edge, day: string) => (
    <input
      key={`${which}-${day}`}
      ref={which === "start" ? startInput : endInput}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={which === "start" ? "시작 날짜" : "끝 날짜"}
      aria-invalid={wrong === which}
      data-on={edge === which ? "" : undefined}
      defaultValue={dayText(day)}
      onClick={(event) => {
        if (edge !== which) event.currentTarget.select();
        open(which);
      }}
      onChange={() => {
        setWrong(null);
        open(which);
      }}
      onKeyDown={(event) => type(event, which, day)}
      onBlur={(event) => leave(event, which, day)}
    />
  );

  return (
    <Popover anchor={anchor} placement="top-center" role="dialog" aria-label="기간 고르기" className="jrn-period" data-context-menu="" focus={false} onClose={onClose}>
      <PopoverFrame>
        <div className="jrn-period-dates">
          {dateInput("start", shown[0])}
          <span aria-hidden="true">–</span>
          {dateInput("end", shown[1])}
        </div>
        <p className="jrn-period-ask" aria-live="polite">{asking}</p>
        {monthMode ? (
          <>
            <div className="jrn-period-turn">
              <button type="button" aria-label="이전 해" disabled={year <= yearOf(first)} onClick={() => setYear(year - 1)}>‹</button>
              <button ref={yearButton} type="button" className="jrn-period-name" aria-label={`${year}년 전체`} disabled={jumping} onClick={() => choose(yearRange(year, first, today))}>{`${year}년`}</button>
              <button type="button" aria-label="다음 해" disabled={year >= yearOf(today)} onClick={() => setYear(year + 1)}>›</button>
            </div>
            <div className="jrn-period-months" role="group" aria-label="월" onPointerLeave={() => setPointed(null)}>
              {MONTHS.map((each) => {
                const name = `${year}-${each}`;
                const ahead = name > today.slice(0, 7);
                return (
                  <button
                    key={each}
                    type="button"
                    aria-label={`${year}년 ${Number(each)}월`}
                    data-mark={mark(name, shownMonths)}
                    disabled={ahead}
                    onPointerDown={(event) => {
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                      if (event.button === 0 && edge === null && !ahead) setDrag([name, name]);
                    }}
                    onPointerEnter={() => {
                      if (ahead) return;
                      setPointed(name);
                      setDrag((now) => (now === null ? null : [now[0], name]));
                    }}
                    onClick={(event) => {
                      if (event.detail === 0 || edge !== null) pressMonth(name);
                    }}
                  >
                    {`${Number(each)}월`}
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <div className="jrn-period-turn">
              <button type="button" aria-label="이전 달" disabled={month <= first.slice(0, 7)} onClick={() => setMonth(besideMonth(month, -1))}>‹</button>
              <button
                type="button"
                className="jrn-period-name"
                aria-label={`${yearOf(month)}년 ${monthOf(month)}월, 다른 달 고르기`}
                onClick={() => {
                  setYear(yearOf(month));
                  setJumping(true);
                }}
              >
                {`${yearOf(month)}년 ${monthOf(month)}월`}
              </button>
              <button type="button" aria-label="다음 달" disabled={month >= today.slice(0, 7)} onClick={() => setMonth(besideMonth(month, 1))}>›</button>
            </div>
            <div className="jrn-period-days" onPointerLeave={() => setPointed(null)}>
              {WEEKDAYS.map((weekday) => <small key={weekday}>{weekday}</small>)}
              {monthCells(yearOf(month), monthOf(month), first, today).map((cell, index) =>
                cell === null ? (
                  <span key={`pad-${index}`} />
                ) : (
                  <button key={cell.day} type="button" aria-label={`${monthOf(month)}월 ${cell.date}일`} disabled={cell.disabled} data-mark={mark(cell.day, shownDays)} onPointerEnter={() => setPointed(cell.day)} onClick={() => place(cell.day)}>
                    {cell.date}
                  </button>
                ),
              )}
            </div>
          </>
        )}
        <div className="jrn-period-presets" role="group" aria-label="최근 기간">
          {periodPresets(first, today).map(({ name, range }) => (
            <button key={name} type="button" aria-label={`최근 ${name}`} aria-pressed={sameRange(picked, range)} onClick={() => choose(range)}>
              {name}
            </button>
          ))}
        </div>
      </PopoverFrame>
    </Popover>
  );
}
