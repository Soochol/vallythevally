import type { Period } from "../../api/generated/Period";
import { isMinutePeriod, MINUTE_PERIODS } from "../../lib/symbol";

export const periodGroup = (period: Period): Period[] => (isMinutePeriod(period) ? [...MINUTE_PERIODS] : [period]);
