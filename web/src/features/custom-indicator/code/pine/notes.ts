import { differs } from "./operand";

export const SPARSE = differs("값이 없는 봉이 섞이면 파인과 세는 법이 달라 값이 다를 수 있습니다");
export const LATE_START = differs("앞쪽 봉이 비어 있어 첫 값이 나오는 봉이 다를 수 있습니다");
export const UNPICKED_BRANCH = differs("파인은 고른 쪽만 계산해 값이 다를 수 있습니다");
export const SKIPPED_SIDE = differs("파인은 앞 조건에 따라 뒤쪽을 계산하지 않아 값이 다를 수 있습니다");
export const MISSING_COMPARE = differs("값이 없는 봉에서는 결과가 다를 수 있습니다");
