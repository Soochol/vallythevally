import type { Venue } from "../../api/generated/Venue";
import { Icon } from "../../ui/icons";

const LIT_OPACITY = {
  combined: { krx: 0.45, nxt: 0.45 },
  krx: { krx: 1, nxt: 0 },
  nxt: { krx: 0, nxt: 1 },
} as const satisfies Record<Venue, { krx: number; nxt: number }>;

function ExchangeCircle({ cx, lit }: { cx: number; lit: number }) {
  return <circle cx={cx} cy="12" r="5.25" fill={lit > 0 ? "currentColor" : "none"} fillOpacity={lit} strokeOpacity={lit > 0 ? 1 : 0.6} />;
}

export function VenueIcon({ venue, size = 16 }: { venue: Venue; size?: number }) {
  const lit = LIT_OPACITY[venue];
  return (
    <Icon size={size} data-venue-icon={venue}>
      <ExchangeCircle cx={8.5} lit={lit.krx} />
      <ExchangeCircle cx={15.5} lit={lit.nxt} />
    </Icon>
  );
}
