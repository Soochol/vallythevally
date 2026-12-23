import { formatUtcMsToDay, parseDayUtcMs, seededRng, snapTick, tfStepMinutes } from "./journalEngine";
import type { JournalBar, JournalTf, JournalTrade } from "./journalTypes";

interface DemoPriceAnchor {
  closePrice: number;
  minPrice: number;
  maxPrice: number;
}

function recordDemoAnchor(map: Map<string, DemoPriceAnchor>, key: string, price: number): void {
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, { closePrice: price, minPrice: price, maxPrice: price });
    return;
  }
  existing.closePrice = price;
  if (price < existing.minPrice) existing.minPrice = price;
  if (price > existing.maxPrice) existing.maxPrice = price;
}

export function synthesizeDemoBars(trades: readonly JournalTrade[], tf: JournalTf): readonly JournalBar[] {
  if (trades.length === 0) return [];
  const primary = trades[0]!;
  const combinedSeed = trades.reduce((acc, t) => (acc ^ (t.demoSeed ?? 1234567)) >>> 0, 0) || 1234567;
  const tfSalt = tf === "D" ? 911 : tf === "10" ? 1009 : tf === "5" ? 505 : tf === "3" ? 303 : 101;
  const r = seededRng(combinedSeed ^ tfSalt);
  const allFills = trades
    .flatMap((t) => [...t.buys, ...t.sells])
    .sort((a, b) => a.day.localeCompare(b.day) || a.minutes - b.minutes);
  const basePx = allFills[0]?.price ?? primary.avgBuy;
  const totalNet = trades.reduce((sum, t) => sum + t.net, 0);

  if (tf === "D") {
    let minEntryDay = primary.entryDay;
    let maxExitDay = primary.exitDay;
    for (const t of trades) {
      if (t.entryDay < minEntryDay) minEntryDay = t.entryDay;
      if (t.exitDay > maxExitDay) maxExitDay = t.exitDay;
    }
    for (const f of allFills) {
      if (f.day < minEntryDay) minEntryDay = f.day;
      if (f.day > maxExitDay) maxExitDay = f.day;
    }

    const preDays = 28;
    const postDays = 6;
    const days: string[] = [];
    let curMs = parseDayUtcMs(minEntryDay);
    let back = preDays;
    while (back > 0) {
      curMs -= 864e5;
      const dow = new Date(curMs).getUTCDay();
      if (dow >= 1 && dow <= 5) {
        days.unshift(formatUtcMsToDay(curMs));
        back -= 1;
      }
    }
    days.push(minEntryDay);
    curMs = parseDayUtcMs(minEntryDay);
    const maxExitMs = parseDayUtcMs(maxExitDay);
    while (curMs < maxExitMs) {
      curMs += 864e5;
      const dow = new Date(curMs).getUTCDay();
      const iso = formatUtcMsToDay(curMs);
      if ((dow >= 1 && dow <= 5) || iso === maxExitDay) {
        days.push(iso);
      }
    }
    let fwd = postDays;
    while (fwd > 0) {
      curMs += 864e5;
      const dow = new Date(curMs).getUTCDay();
      if (dow >= 1 && dow <= 5) {
        days.push(formatUtcMsToDay(curMs));
        fwd -= 1;
      }
    }

    const anchorsByDay = new Map<string, DemoPriceAnchor>();
    for (const f of allFills) recordDemoAnchor(anchorsByDay, f.day, f.price);
    const anchorIndices: { readonly idx: number; readonly price: number }[] = [];
    for (let i = 0; i < days.length; i += 1) {
      const anchor = anchorsByDay.get(days[i]!);
      if (anchor !== undefined) anchorIndices.push({ idx: i, price: anchor.closePrice });
    }

    const bars: JournalBar[] = [];
    const scale = basePx * 0.015;
    let px = snapTick(basePx * (totalNet >= 0 ? 0.92 : 1.06));
    let nextAnchorPos = 0;
    for (let i = 0; i < days.length; i += 1) {
      while (nextAnchorPos < anchorIndices.length && anchorIndices[nextAnchorPos]!.idx < i) {
        nextAnchorPos += 1;
      }
      const nextAnchor = anchorIndices[nextAnchorPos];
      const day = days[i]!;
      const exactAnchor = anchorsByDay.get(day);
      const o = px;
      const drift = nextAnchor !== undefined ? (nextAnchor.price - px) / Math.max(1, nextAnchor.idx - i + 1) : 0;
      const c = exactAnchor !== undefined ? exactAnchor.closePrice : snapTick(o + drift + (r() - 0.5) * scale * 1.8);
      const rawH = snapTick(Math.max(o, c) + r() * scale * 0.9);
      const rawL = snapTick(Math.min(o, c) - r() * scale * 0.9);
      const h = exactAnchor !== undefined ? Math.max(rawH, exactAnchor.maxPrice) : rawH;
      const l = exactAnchor !== undefined ? Math.min(rawL, exactAnchor.minPrice) : rawL;
      bars.push({ t: Math.floor(parseDayUtcMs(day) / 1000) - 9 * 3600, o, h, l, c, v: Math.round(800 + r() * 2400), day, minutes: 540 });
      px = c;
    }
    return bars;
  }

  const step = tfStepMinutes(tf);
  const preCount = 18;
  const postCount = 14;
  const dayRanges = new Map<string, { minM: number; maxM: number }>();
  const includeMinute = (day: string, minutes: number) => {
    const existing = dayRanges.get(day);
    if (existing === undefined) {
      dayRanges.set(day, { minM: minutes, maxM: minutes });
      return;
    }
    if (minutes < existing.minM) existing.minM = minutes;
    if (minutes > existing.maxM) existing.maxM = minutes;
  };
  for (const f of allFills) {
    includeMinute(f.day, f.minutes);
  }
  if (dayRanges.size === 0) {
    for (const t of trades) {
      includeMinute(t.exitDay, t.entryMin);
      includeMinute(t.exitDay, t.exitMin);
    }
  }

  const sortedDays = [...dayRanges.keys()].sort();
  const slots: { readonly day: string; readonly dayMs: number; readonly minutes: number }[] = [];
  for (const day of sortedDays) {
    const { minM, maxM } = dayRanges.get(day)!;
    const minBucket = Math.floor(minM / step) * step;
    const maxBucket = Math.max(minBucket + step, Math.floor(maxM / step) * step);
    const startM = Math.min(minBucket, Math.max(480, minBucket - preCount * step));
    const desiredEndM = Math.max(maxBucket + postCount * step, startM + (preCount + 4 + postCount) * step);
    const endM = Math.max(maxBucket, Math.min(1440 - step, desiredEndM));
    const dayMs = parseDayUtcMs(day);
    for (let m = startM; m <= endM; m += step) {
      slots.push({ day, dayMs, minutes: m });
    }
  }

  const anchorsBySlot = new Map<string, DemoPriceAnchor>();
  for (const f of allFills) {
    const bucket = Math.floor(f.minutes / step) * step;
    recordDemoAnchor(anchorsBySlot, `${f.day}|${bucket}`, f.price);
  }
  const anchorIndices: { readonly idx: number; readonly price: number }[] = [];
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i]!;
    const anchor = anchorsBySlot.get(`${s.day}|${s.minutes}`);
    if (anchor !== undefined) anchorIndices.push({ idx: i, price: anchor.closePrice });
  }

  const bars: JournalBar[] = [];
  const scale = basePx * 0.0024 * Math.sqrt(step);
  let px = snapTick(basePx + (totalNet >= 0 ? -scale * 2 : scale * 2));
  let nextAnchorPos = 0;
  for (let i = 0; i < slots.length; i += 1) {
    while (nextAnchorPos < anchorIndices.length && anchorIndices[nextAnchorPos]!.idx < i) {
      nextAnchorPos += 1;
    }
    const nextAnchor = anchorIndices[nextAnchorPos];
    const slot = slots[i]!;
    const exactAnchor = anchorsBySlot.get(`${slot.day}|${slot.minutes}`);
    const o = px;
    const drift = nextAnchor !== undefined ? (nextAnchor.price - px) / Math.max(1, nextAnchor.idx - i + 1) : 0;
    const c = exactAnchor !== undefined ? exactAnchor.closePrice : snapTick(o + drift + (r() - 0.5) * scale * 2);
    const rawH = snapTick(Math.max(o, c) + r() * scale * 0.9);
    const rawL = snapTick(Math.min(o, c) - r() * scale * 0.9);
    const h = exactAnchor !== undefined ? Math.max(rawH, exactAnchor.maxPrice) : rawH;
    const l = exactAnchor !== undefined ? Math.min(rawL, exactAnchor.minPrice) : rawL;
    bars.push({
      t: Math.floor(slot.dayMs / 1000) + slot.minutes * 60 - 9 * 3600,
      o,
      h,
      l,
      c,
      v: Math.round(120 + r() * 680 * (exactAnchor !== undefined ? 2.2 : 1)),
      day: slot.day,
      minutes: slot.minutes,
    });
    px = c;
  }
  return bars;
}
