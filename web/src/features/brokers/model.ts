import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";

export interface BrokerCell {
  readonly present: boolean;
  readonly cumulative: number | null;
  readonly net: number | null;
  readonly first: boolean;
  readonly buy: SeenSide;
  readonly sell: SeenSide;
}

export interface SeenSide {
  readonly qty: number;
  readonly seenAt: UnixSeconds | null;
}

export interface BrokerRow {
  readonly code: string;
  readonly name: string;
  readonly cells: readonly BrokerCell[];
}

export interface BrokerGrid {
  readonly times: readonly UnixSeconds[];
  readonly gapBefore: readonly boolean[];
  readonly rows: readonly BrokerRow[];
  readonly snapshots: readonly FeedBrokers[];
}

export interface BrokerState {
  readonly grid: BrokerGrid;
  readonly gapPending: boolean;
}

export type BrokerEvent =
  | { readonly type: "snapshot"; readonly brokers: FeedBrokers }
  | { readonly type: "link"; readonly live: boolean }
  | { readonly type: "resync" };

export const EMPTY_BROKER_STATE: BrokerState = { grid: { times: [], gapBefore: [], rows: [], snapshots: [] }, gapPending: false };

const UNSEEN_SIDE: SeenSide = { qty: 0, seenAt: null };
const ABSENT: BrokerCell = { present: false, cumulative: null, net: null, first: false, buy: UNSEEN_SIDE, sell: UNSEEN_SIDE };
const BRIEF_ABSENCE_SECONDS = 60;

interface SnapshotMember {
  readonly name: string;
  readonly buy: number | null;
  readonly sell: number | null;
}

function membersOf(brokers: FeedBrokers): Map<string, SnapshotMember> {
  const members = new Map<string, SnapshotMember>();
  for (const buy of brokers.buys) members.set(buy.code, { name: buy.name, buy: buy.qty, sell: null });
  for (const sell of brokers.sells) {
    const known = members.get(sell.code);
    members.set(sell.code, { name: known?.name ?? sell.name, buy: known?.buy ?? null, sell: sell.qty });
  }
  return members;
}

function advanceSide(
  last: SeenSide,
  qty: number | null,
  t: UnixSeconds,
  previousTime: UnixSeconds | undefined,
): { readonly side: SeenSide; readonly traded: number } {
  if (qty === null) return { side: last, traded: 0 };
  const side: SeenSide = { qty: Math.max(last.qty, qty), seenAt: t };
  const stayedInTopFive = last.seenAt !== null && (last.seenAt === previousTime || t - last.seenAt <= BRIEF_ABSENCE_SECONDS);
  return { side, traded: stayedInTopFive ? side.qty - last.qty : 0 };
}

function nextCell(last: BrokerCell | null, member: SnapshotMember, t: UnixSeconds, previousTime: UnixSeconds | undefined): BrokerCell {
  const buy = advanceSide(last?.buy ?? UNSEEN_SIDE, member.buy, t, previousTime);
  const sell = advanceSide(last?.sell ?? UNSEEN_SIDE, member.sell, t, previousTime);
  const cumulative = buy.side.qty - sell.side.qty;
  return {
    present: true,
    cumulative,
    net: last === null ? cumulative : buy.traded - sell.traded,
    first: last === null,
    buy: buy.side,
    sell: sell.side,
  };
}

function lastPresentCellBefore(cells: readonly BrokerCell[], limit: number): BrokerCell | null {
  for (let i = Math.min(limit, cells.length) - 1; i >= 0; i--) {
    const cell = cells[i];
    if (cell?.present) return cell;
  }
  return null;
}

function lastKnownCumulative(row: BrokerRow): number | null {
  return lastPresentCellBefore(row.cells, row.cells.length)?.cumulative ?? null;
}

function hasGapBetween(gaps: readonly (readonly [UnixSeconds, UnixSeconds])[], prevTime: UnixSeconds, currTime: UnixSeconds): boolean {
  for (const [from, to] of gaps) {
    if (from < currTime && to > prevTime) return true;
  }
  return false;
}

export function appendSnapshots(
  state: BrokerState,
  snapshots: readonly FeedBrokers[],
  gaps: readonly (readonly [UnixSeconds, UnixSeconds])[],
): BrokerState {
  if (snapshots.length === 0) return state;
  const { grid } = state;
  const oldCols = grid.times.length;
  const lastExisting = oldCols > 0 ? grid.times[oldCols - 1]! : undefined;

  const effective: FeedBrokers[] = [];
  for (const snapshot of snapshots) {
    const prev = effective.length > 0 ? effective[effective.length - 1]!.t : lastExisting;
    if (prev !== undefined && snapshot.t < prev) continue;
    if (effective.length > 0 && snapshot.t === effective[effective.length - 1]!.t) {
      effective[effective.length - 1] = snapshot;
    } else {
      effective.push(snapshot);
    }
  }
  if (effective.length === 0) return state;

  const replaceLast = lastExisting !== undefined && effective[0]!.t === lastExisting;
  const baseCols = replaceLast ? oldCols - 1 : oldCols;
  const totalCols = baseCols + effective.length;

  const times = new Array<UnixSeconds>(totalCols);
  const gapBefore = new Array<boolean>(totalCols);
  const nextSnapshots = new Array<FeedBrokers>(totalCols);
  for (let i = 0; i < baseCols; i++) {
    times[i] = grid.times[i]!;
    gapBefore[i] = grid.gapBefore[i]!;
    nextSnapshots[i] = grid.snapshots[i]!;
  }
  for (let k = 0; k < effective.length; k++) {
    const col = baseCols + k;
    const snap = effective[k]!;
    const currTime = snap.t;
    times[col] = currTime;
    nextSnapshots[col] = snap;
    if (col === 0) {
      gapBefore[col] = false;
    } else if (replaceLast && k === 0) {
      gapBefore[col] = grid.gapBefore[oldCols - 1]! || hasGapBetween(gaps, times[col - 1]!, currTime);
    } else {
      const pending = col === oldCols && state.gapPending;
      gapBefore[col] = pending || hasGapBetween(gaps, times[col - 1]!, currTime);
    }
  }

  const mutableRows = new Map<
    string,
    { code: string; name: string; cells: BrokerCell[]; last: BrokerCell | null }
  >();
  for (const row of grid.rows) {
    const cells = new Array<BrokerCell>(totalCols);
    for (let i = 0; i < baseCols; i++) cells[i] = row.cells[i]!;
    for (let i = baseCols; i < totalCols; i++) cells[i] = ABSENT;
    mutableRows.set(row.code, {
      code: row.code,
      name: row.name,
      cells,
      last: lastPresentCellBefore(row.cells, baseCols),
    });
  }

  for (let k = 0; k < effective.length; k++) {
    const col = baseCols + k;
    const members = membersOf(effective[k]!);
    for (const [code, member] of members) {
      let entry = mutableRows.get(code);
      if (entry === undefined) {
        entry = { code, name: member.name, cells: new Array<BrokerCell>(totalCols).fill(ABSENT), last: null };
        mutableRows.set(code, entry);
      }
      const cell = nextCell(entry.last, member, times[col]!, times[col - 1]);
      entry.cells[col] = cell;
      entry.last = cell;
      entry.name = member.name;
    }
  }

  const rows: BrokerRow[] = [];
  for (const entry of mutableRows.values()) {
    if (entry.last !== null) rows.push({ code: entry.code, name: entry.name, cells: entry.cells });
  }
  const gapPending = totalCols > oldCols ? false : state.gapPending;
  return { grid: { times, gapBefore, rows, snapshots: nextSnapshots }, gapPending };
}

export const MAX_LIVE_BROKER_COLUMNS = 720;

export function compactBrokerGrid(grid: BrokerGrid): BrokerGrid {
  const n = grid.times.length;
  if (n <= MAX_LIVE_BROKER_COLUMNS) return grid;
  const groups: { start: number; end: number }[] = [];
  for (let i = 0; i < n; i++) {
    const minute = Math.floor(grid.times[i]! / 60);
    const prev = groups[groups.length - 1];
    if (prev && Math.floor(grid.times[prev.end]! / 60) === minute && !grid.gapBefore[i]) {
      prev.end = i;
    } else {
      groups.push({ start: i, end: i });
    }
  }
  if (groups.length === n) return grid;
  const times = groups.map((group) => grid.times[group.end]!);
  const gapBefore = groups.map((group) => grid.gapBefore[group.start]!);
  const snapshots = groups.map((group) => grid.snapshots[group.end]!);
  const rows: BrokerRow[] = grid.rows.map((row) => {
    const cells = new Array<BrokerCell>(groups.length);
    for (let g = 0; g < groups.length; g++) {
      const { start, end } = groups[g]!;
      const present = row.cells.slice(start, end + 1).filter((cell) => cell.present);
      const latest = present[present.length - 1];
      cells[g] = latest === undefined
        ? ABSENT
        : { ...latest, net: present.reduce((sum, cell) => sum + (cell.net ?? 0), 0), first: present[0]!.first };
    }
    return { code: row.code, name: row.name, cells };
  });
  return { times, gapBefore, rows, snapshots };
}

export function compactBrokerState(state: BrokerState): BrokerState {
  if (state.grid.times.length <= MAX_LIVE_BROKER_COLUMNS) return state;
  const compacted = compactBrokerGrid(state.grid);
  return compacted === state.grid ? state : { ...state, grid: compacted };
}

export function reduceBrokerEvents(state: BrokerState, events: readonly BrokerEvent[]): BrokerState {
  let next = state;
  let batch: FeedBrokers[] = [];
  const flush = () => {
    if (batch.length === 0) return;
    next = appendSnapshots(next, batch, []);
    batch = [];
  };
  for (const event of events) {
    if (event.type === "snapshot") {
      batch.push(event.brokers);
    } else {
      flush();
      next = reduceBrokers(next, event);
    }
  }
  flush();
  return compactBrokerState(next);
}

export function reduceBrokers(state: BrokerState, event: BrokerEvent): BrokerState {
  switch (event.type) {
    case "snapshot":
      return appendSnapshots(state, [event.brokers], []);
    case "link":
      return event.live || state.gapPending ? state : { ...state, gapPending: true };
    case "resync":
      return state.gapPending ? state : { ...state, gapPending: true };
  }
}

export function cumulativeAt(row: BrokerRow, index: number): number | null {
  for (let i = Math.min(index, row.cells.length - 1); i >= 0; i--) {
    const cumulative = row.cells[i]?.cumulative ?? null;
    if (cumulative !== null) return cumulative;
  }
  return null;
}

export function sortedRows(grid: BrokerGrid): readonly BrokerRow[] {
  const finalNet = (row: BrokerRow) => Math.abs(lastKnownCumulative(row) ?? 0);
  return [...grid.rows].sort((a, b) => finalNet(b) - finalNet(a));
}

export interface LineSegment {
  readonly from: number;
  readonly values: readonly number[];
}

export function lineSegments(row: BrokerRow): readonly LineSegment[] {
  const segments: { from: number; values: number[] }[] = [];
  let continuing = false;
  for (let index = 0; index < row.cells.length; index++) {
    const cell = row.cells[index];
    const cumulative = cell?.cumulative ?? null;
    if (!cell?.present || cumulative === null) {
      continuing = false;
      continue;
    }
    if (!continuing) segments.push({ from: index, values: [] });
    segments[segments.length - 1]?.values.push(cumulative);
    continuing = true;
  }
  return segments;
}

export function startedAt(grid: BrokerGrid): UnixSeconds | null {
  return grid.times[0] ?? null;
}

export function snapshotAtOrBefore(snapshots: readonly FeedBrokers[], t: UnixSeconds | null): FeedBrokers | null {
  if (snapshots.length === 0) return null;
  if (t === null) return snapshots[snapshots.length - 1] ?? null;
  let lo = 0;
  let hi = snapshots.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (snapshots[mid]!.t <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found < 0 ? null : (snapshots[found] ?? null);
}

export interface TimeTick {
  readonly column: number;
  readonly time: UnixSeconds;
}

const TICK_SECONDS = 30 * 60;

export function halfHourTicks(times: readonly UnixSeconds[]): readonly TimeTick[] {
  const ticks: TimeTick[] = [];
  let previousSlot: number | null = null;
  times.forEach((time, column) => {
    const slot = Math.floor(time / TICK_SECONDS);
    if (previousSlot !== null && slot > previousSlot) ticks.push({ column, time: slot * TICK_SECONDS });
    previousSlot = slot;
  });
  return ticks;
}
