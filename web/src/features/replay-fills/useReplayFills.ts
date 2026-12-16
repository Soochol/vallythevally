import type { Broker } from "../../api/generated/Broker";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type FillClock, fillClockOf, type ReplayFill, type ReplayHolding } from "../../journal/replayFills";

export interface FillAccount {
  readonly ref: string;
  readonly broker: Broker;
}

export interface ReplayMoment {
  readonly date: string;
  readonly today: string;
  readonly secondOfDay: number;
}

export interface ReplayDayFills {
  readonly fills: readonly ReplayFill[];
  readonly clock: FillClock;
}

const NO_FILLS: readonly ReplayFill[] = [];

export function useReplayDayFills(_code: SymbolCode, _date: string | null, account: FillAccount | null): ReplayDayFills {
  return { fills: NO_FILLS, clock: account === null ? "fill" : fillClockOf(account.broker) };
}

export function useReplayHolding(_code: SymbolCode, moment: ReplayMoment | null, _account: FillAccount | null, _quantityNow: number | null): ReplayHolding | null {
  return moment === null ? null : { kind: "loading" };
}
