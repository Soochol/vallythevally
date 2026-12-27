import type { Bar } from "../api/generated/Bar";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { History } from "./barFeed";
import { barIndexAt, type ReadyStatus } from "./chartTypes";

export class ShownBars {
  rawHistory: History | null = null;
  history: History | null = null;
  ready: ReadyStatus | null = null;
  private list: Bar[] = [];
  private owned = true;
  private hover: { readonly index: number | null; readonly time: UnixSeconds | null } = { index: null, time: null };

  get bars(): Bar[] {
    return this.list;
  }

  get hoverIndex(): number | null {
    return this.hover.index;
  }

  get hoverTime(): UnixSeconds | null {
    return this.hover.time;
  }

  show(bars: Bar[], owned: boolean): void {
    this.list = bars;
    this.owned = owned;
  }

  putLast(bar: Bar, appended: boolean): void {
    if (!this.owned) this.show(this.list.slice(), true);
    if (appended) this.list.push(bar);
    else this.list[this.list.length - 1] = bar;
  }

  redraw(draw: (bars: Bar[], owned: boolean) => void): void {
    draw(this.list, this.owned);
  }

  pointAt(time: UnixSeconds | null): boolean {
    const { index: heldIndex, time: heldTime } = this.hover;
    const index = time === null || this.list.length === 0 ? null : heldIndex !== null && this.list[heldIndex]?.t === time ? heldIndex : barIndexAt(this.list, time);
    if (time === heldTime && index === heldIndex) return false;
    this.hover = { index, time };
    return true;
  }

  refindHover(): void {
    const { time } = this.hover;
    if (time !== null) this.hover = { index: barIndexAt(this.list, time), time };
  }

  clearHover(): void {
    this.hover = { index: null, time: null };
  }
}
