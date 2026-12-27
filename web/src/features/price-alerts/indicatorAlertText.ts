import { periodBarLabel } from "../../lib/symbol";
import type { IndicatorRing } from "../../stores/indicatorAlerts";

export const ALERT_SCOPE_TEXT = "앱을 열어 둔 동안, 화면에 띄운 차트에서만 울립니다";
export const OPEN_HINT_TEXT = "누르면 차트가 열립니다";

export const indicatorHeadline = ({ name, label }: IndicatorRing): string => `${name} ${label}`;

export const indicatorDetail = ({ period }: IndicatorRing, more: number, time: string): string => `${periodBarLabel(period)}, ${more > 0 ? `이어서 ${more}건 더 울림` : time}`;

export const indicatorNoticeBody = (ring: IndicatorRing, more: number): string => indicatorDetail(ring, more, OPEN_HINT_TEXT);
