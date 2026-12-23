export interface ArrivalInput {
  readonly scrolled: number;
  readonly distance: number;
  readonly stage: { readonly width: number; readonly height: number };
  readonly slot: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

export interface RiverArrival {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly veil: number;
  readonly detail: number;
}

const LABEL_SHARE = 0.105;
const START_LIFT = 0.012;
const START_HEIGHT = 1.06;
const VEIL_GONE_AT = 0.6;
const DETAIL_FROM = 0.86;
const LANDED_SLACK = 1;

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const mix = (from: number, to: number, share: number): number => from + (to - from) * share;
const ease = (share: number): number => (share < 0.5 ? 2 * share * share : 1 - (2 - 2 * share) ** 2 / 2);

export function riverArrivalAt({ scrolled, distance, stage, slot }: ArrivalInput, stepped: boolean): RiverArrival | null {
  if (distance <= 0 || scrolled > distance - LANDED_SLACK || slot.width <= 0 || slot.height <= 0) return null;
  const raw = clamp01(scrolled / distance);
  const progress = stepped ? Math.round(raw) : raw;
  if (progress === 1) return null;
  const share = ease(progress);
  const landedY = slot.y + scrolled - distance;
  const startWidth = stage.width / (1 - LABEL_SHARE * 2);
  const width = mix(startWidth, slot.width, share);
  const height = mix(stage.height * START_HEIGHT, slot.height, share);
  return {
    x: mix(-startWidth * LABEL_SHARE, slot.x, share) - slot.x,
    y: mix(-stage.height * START_LIFT, landedY, share) - slot.y,
    scaleX: width / slot.width,
    scaleY: height / slot.height,
    veil: 1 - clamp01(progress / VEIL_GONE_AT),
    detail: clamp01((progress - DETAIL_FROM) / (1 - DETAIL_FROM)),
  };
}

export interface LeadScroll {
  readonly from: number;
  readonly to: number;
  readonly distance: number;
  readonly headroom: number;
}

export function leadRestAfter({ from, to, distance, headroom }: LeadScroll): number | null {
  if (distance <= 0 || to === from) return null;
  const middle = distance / 2;
  if (to > from) {
    const landsNearby = from < distance && to >= middle && to < distance + headroom;
    return landsNearby && Math.abs(to - distance) >= 1 ? distance : null;
  }
  return to > 0 && to < middle ? 0 : null;
}
