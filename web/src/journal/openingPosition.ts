import type { ExecutionHistory } from "../api/executionHistory";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { addDays, enumerateDays, MAX_CACHED_DAYS_PER_ACCOUNT, normalizeDay } from "./historyPlan";
import { fillsOfSymbol, type PositionState, positionAfter } from "./replayFills";

const PIECE_CALENDAR_DAYS = 28;

export interface OpeningTrace {
  readonly code: string;
  readonly day: string;
  readonly today: string;
  readonly quantityAtTodayOpen: number;
  readonly fetchDays: (from: string, to: string) => Promise<ExecutionHistory>;
  readonly signal?: AbortSignal;
}

interface Piece {
  readonly days: ReadonlyMap<string, readonly TradingExecution[]>;
  readonly trustedFrom: string;
}

type Executions = ReadonlyMap<string, readonly TradingExecution[]>;

async function askPiece(trace: OpeningTrace, from: string, to: string): Promise<Piece> {
  let pending = Number.POSITIVE_INFINITY;
  for (;;) {
    if (trace.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const { history, past } = await trace.fetchDays(from, to);
    if (history.pendingDays === 0) {
      const days = new Map(history.days.map((entry) => [normalizeDay(entry.day), entry.executions] as const));
      return { days, trustedFrom: past.kind === "cut" ? normalizeDay(past.before) : from };
    }
    if (history.pendingDays >= pending) throw new Error("체결 이력을 끝까지 받지 못했습니다");
    pending = history.pendingDays;
  }
}

function netBought(executions: readonly TradingExecution[] | undefined, code: string): number {
  return fillsOfSymbol(executions ?? [], code).reduce((net, fill) => net + (fill.side === "buy" ? fill.quantity : -fill.quantity), 0);
}

function replayForward(code: string, executions: Executions, flatFrom: string, day: string): PositionState {
  let position: PositionState = { kind: "known", position: null };
  for (const past of enumerateDays(flatFrom, addDays(day, -1))) {
    position = positionAfter(position, fillsOfSymbol(executions.get(past) ?? [], code));
  }
  return position;
}

export async function traceOpeningPosition(trace: OpeningTrace): Promise<PositionState> {
  const today = normalizeDay(trace.today);
  const requested = normalizeDay(trace.day);
  const day = requested < today ? requested : today;
  const oldest = addDays(today, -(MAX_CACHED_DAYS_PER_ACCOUNT - 1));
  const executions = new Map<string, readonly TradingExecution[]>();
  let quantity = trace.quantityAtTodayOpen;
  if (quantity < 0) return { kind: "unknown", reason: "quantity_mismatch" };
  let flatFrom = day === today && quantity === 0 ? day : null;
  let unexplored = today;

  while (flatFrom === null) {
    const to = addDays(unexplored, -1);
    if (to < oldest) return { kind: "unknown", reason: "history_cut" };
    const from = [oldest, addDays(to, 1 - PIECE_CALENDAR_DAYS)].reduce((a, b) => (a > b ? a : b));
    const piece = await askPiece(trace, from, to);
    for (const walked of enumerateDays(from, to).reverse()) {
      if (walked < piece.trustedFrom) return { kind: "unknown", reason: "history_cut" };
      const bought = piece.days.get(walked);
      if (bought !== undefined) executions.set(walked, bought);
      quantity -= netBought(bought, trace.code);
      if (quantity < 0) return { kind: "unknown", reason: "quantity_mismatch" };
      if (walked <= day && quantity === 0) {
        flatFrom = walked;
        break;
      }
    }
    unexplored = from;
  }
  return replayForward(trace.code, executions, flatFrom, day);
}
