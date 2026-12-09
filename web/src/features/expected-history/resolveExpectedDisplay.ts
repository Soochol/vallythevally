import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { viForExpected } from "../../stores/expectedHistory";
import { type ExpectedFill, visibleExpected } from "../book/sessionWindows";

export interface ExpectedDisplayInput {
  readonly live: boolean;
  readonly frameTime: UnixSeconds | null;
  readonly expected: ExpectedFill | null;
  readonly nowSeconds: UnixSeconds;
  readonly venue: Venue;
  readonly nxtEnabled: boolean;
  readonly krxVi: ViState | null;
  readonly nxtVi: ViState | null;
  readonly hiddenByRelay: boolean;
}

export interface ExpectedDisplay {
  readonly expected: ExpectedFill | null;
  readonly venueVi: ViState | null;
  readonly activeVi: ViState | null;
}

export function resolveExpectedDisplay(input: ExpectedDisplayInput): ExpectedDisplay {
  const { live, frameTime, expected, nowSeconds, venue, nxtEnabled, krxVi, nxtVi, hiddenByRelay } = input;
  const venueVi = viForExpected(venue, krxVi, nxtVi, nowSeconds, frameTime);
  const activeVi = venueVi?.active === true ? venueVi : null;
  const shown = live && !hiddenByRelay ? visibleExpected(frameTime, nowSeconds, expected, venueVi, venue, nxtEnabled) : null;
  return { expected: shown, venueVi, activeVi };
}
