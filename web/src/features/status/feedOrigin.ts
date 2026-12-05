import { useFeedOriginStore, useSecondaryActive } from "../../stores/feedOrigin";

export const SECONDARY_BANNER_TEXT = "실시간 시세가 잠시 멈췄습니다. 보조 시세로 보여 드립니다(VI·프로그램·거래원 제외)";
export const SECONDARY_BANNER_DETAIL = "보조 시세로 이어 받는 동안 VI·프로그램·거래원은 받지 못합니다. 주 시세가 돌아오면 자동으로 바꿉니다.";

export interface SecondaryBanner {
  text: string;
  detail: string;
  dismiss(): void;
}

export function useSecondaryBanner(): SecondaryBanner | null {
  const active = useSecondaryActive();
  const dismissed = useFeedOriginStore((s) => s.dismissed);
  if (!active || dismissed) return null;
  return { text: SECONDARY_BANNER_TEXT, detail: SECONDARY_BANNER_DETAIL, dismiss: () => useFeedOriginStore.getState().dismiss() };
}
