import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { barSettledAtMs, samePrices } from "../lib/barClose";
import type { SubEvent } from "./marketSocket";

export interface BarOutput {
  confirmed(bar: Bar, complete: boolean): void;
  replaced(from: UnixSeconds): void;
  gapFilled(from: UnixSeconds): void;
}

export const UNSEQUENCED_HUB_BAR = Number.MAX_SAFE_INTEGER;

export const barOutput = (sub: string, deliver: (event: SubEvent) => void): BarOutput => ({
  confirmed: (bar, complete) => deliver({ type: "confirmed", sub, seq: UNSEQUENCED_HUB_BAR, bar, ...(complete ? {} : { incomplete: true }) }),
  replaced: (from) => deliver({ type: "reload", sub, seq: UNSEQUENCED_HUB_BAR, reason: "replaced", from }),
  gapFilled: (from) => deliver({ type: "reload", sub, seq: UNSEQUENCED_HUB_BAR, reason: "gap_filled", from }),
});

type SameBar = (official: Bar, shown: Bar) => boolean;

export const officialStands = (official: Bar, shown: Bar | null, newestClosedT: UnixSeconds | null, same: SameBar = samePrices): boolean =>
  official.t === newestClosedT || (shown !== null && same(official, shown));

export type BarVerdict = { readonly kind: "confirmed"; readonly bar: Bar } | { readonly kind: "replaced"; readonly from: UnixSeconds };

export interface PollRule {
  readonly same: SameBar;
  readonly leftBehind: (page: BarsPage, t: UnixSeconds) => boolean;
}

interface Unsettled {
  readonly shown: Bar | null;
  readonly checkAtMs: number;
}

export class UnsettledBars {
  private readonly held = new Map<UnixSeconds, Unsettled>();

  constructor(
    private readonly period: Period,
    private readonly rule: PollRule,
  ) {}

  get nextCheckAtMs(): number | null {
    return this.held.size === 0 ? null : Math.min(...[...this.held.values()].map(({ checkAtMs }) => checkAtMs));
  }

  get shownBars(): readonly Bar[] {
    return [...this.held.values()].flatMap(({ shown }) => (shown === null ? [] : [shown]));
  }

  hold(t: UnixSeconds, shown: Bar | null, checkAtMs: number = barSettledAtMs(t, this.period)): void {
    this.held.set(t, { shown, checkAtMs });
  }

  holdUnlessSettled(bar: Bar, askedAtMs: number): boolean {
    const settled = askedAtMs >= barSettledAtMs(bar.t, this.period);
    if (!settled) this.hold(bar.t, bar);
    return settled;
  }

  clear(): void {
    this.held.clear();
  }

  judge(page: BarsPage, askedAtMs: number, newestClosedT: UnixSeconds): readonly BarVerdict[] {
    const verdicts: BarVerdict[] = [];
    for (const [t, { shown, checkAtMs }] of this.held) {
      if (askedAtMs < checkAtMs) continue;
      const official = page.bars.find((bar) => bar.t === t);
      if (official === undefined && !this.rule.leftBehind(page, t)) continue;
      this.held.delete(t);
      const stands = official !== undefined && officialStands(official, shown, newestClosedT, this.rule.same);
      verdicts.push(stands ? { kind: "confirmed", bar: official } : { kind: "replaced", from: t });
    }
    return verdicts;
  }
}
