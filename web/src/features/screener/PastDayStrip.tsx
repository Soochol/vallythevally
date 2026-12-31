import { type KeyboardEvent, type PointerEvent, useMemo, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { ScreenerHistoryDay } from "../../api/generated/ScreenerHistoryDay";
import { TipDrop } from "../overlay/TipDrop";
import { pastDayLabel } from "./pastDays";

const BAR_TOP = 2;
const BAR_BOTTOM = 30;
const round = (value: number) => Math.round(value * 100) / 100;
const share = (index: number, total: number) => (index + 0.5) / total;

interface Props {
  readonly days: readonly ScreenerHistoryDay[];
  readonly shownDay: KstDate | null;
  readonly marked: ReadonlySet<KstDate>;
  readonly referenceYear: string;
  onSeek(day: KstDate): void;
}

export function PastDayStrip({ days, shownDay, marked, referenceYear, onSeek }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [aimed, setAimed] = useState<number | null>(null);
  const most = useMemo(() => Math.max(1, ...days.map((day) => day.count)), [days]);
  const bars = useMemo(() => {
    const width = 100 / days.length;
    return days.map(({ count }, at) => (count === 0 ? "" : `M${round((at + 0.14) * width)} ${BAR_BOTTOM}V${round(BAR_BOTTOM - Math.max(1.5, (count / most) * (BAR_BOTTOM - BAR_TOP)))}h${round(width * 0.72)}V${BAR_BOTTOM}Z`)).join("");
  }, [days, most]);
  if (days.length === 0) return null;
  const shownAt = days.findIndex(({ day }) => day === shownDay);
  const pointed = aimed === null ? null : days[aimed] ?? null;
  const text = ({ day, count }: ScreenerHistoryDay) => `${pastDayLabel(day, referenceYear)} ${count.toLocaleString("ko-KR")}종목`;
  const indexAt = (event: PointerEvent) => {
    const box = root.current!.getBoundingClientRect();
    return Math.max(0, Math.min(days.length - 1, Math.floor(((event.clientX - box.left) / Math.max(1, box.width)) * days.length)));
  };
  const barAnchor = (ratio: number) => {
    const box = root.current?.getBoundingClientRect();
    return box && { left: box.left + box.width * ratio, right: box.left + box.width * ratio, top: box.top, bottom: box.bottom };
  };
  const seek = (index: number) => onSeek(days[index]!.day);
  const onKeyDown = (event: KeyboardEvent) => {
    const from = shownAt < 0 ? days.length - 1 : shownAt;
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (step === 0) return;
    event.preventDefault();
    for (let at = from + step; at >= 0 && at < days.length; at += step) if (days[at]!.count > 0) return seek(at);
  };
  const edge = pointed === null ? 0 : share(aimed!, days.length);
  return (
    <div
      ref={root}
      role="slider"
      tabIndex={0}
      aria-label="검색된 날"
      aria-valuemin={0}
      aria-valuemax={days.length - 1}
      aria-valuenow={Math.max(0, shownAt)}
      aria-valuetext={shownAt < 0 ? undefined : text(days[shownAt]!)}
      data-chart-control
      className="past-strip"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        seek(indexAt(event));
      }}
      onPointerMove={(event) => {
        const index = indexAt(event);
        setAimed(index);
        if (event.currentTarget.hasPointerCapture(event.pointerId) && index !== aimed) seek(index);
      }}
      onPointerLeave={() => setAimed(null)}
      onKeyDown={onKeyDown}
    >
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d={bars} /></svg>
      {shownAt >= 0 && <i className="past-strip-now" style={{ left: `${share(shownAt, days.length) * 100}%` }} />}
      {pointed !== null && <i className="past-strip-aim" style={{ left: `${edge * 100}%` }} />}
      {days.map(({ day }, at) => marked.has(day) && <i key={day} data-marked-day={day} className="past-strip-dot" style={{ left: `${share(at, days.length) * 100}%` }} />)}
      {pointed !== null && <TipDrop anchor={() => barAnchor(edge)} within={() => root.current?.getBoundingClientRect()} placement="top-center" follows contentKey="past-day">{text(pointed)}</TipDrop>}
    </div>
  );
}
