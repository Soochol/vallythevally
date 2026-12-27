const DRAWING = "선·상자·글자를 직접 그리는 함수는 옮길 수 없습니다";
const LISTS = "배열·행렬·맵은 옮길 수 없습니다";
const SHAPES = "이 모양의 그림은 옮길 수 없습니다";
const ALERT_MESSAGE = "파인 `alert()`는 조건이 아니라 메시지를 받아 옮길 수 없습니다";
const ALERT_ALONE = "`alertcondition`은 한 줄에 따로 쓴 것만 옮길 수 있습니다";
const ELSEWHERE = "다른 종목이나 다른 시간대의 값은 옮길 수 없습니다";
const TRADING = "매매 함수(strategy)는 옮길 수 없습니다";
export const BLOCK = "조건에 따라 나뉘는 블록은 옮길 수 없습니다";
export const NEIGHBOR = "블록 안에 옮길 수 없는 줄이 있어 함께 남깁니다";
export const MADE_INSIDE = "블록 안에서 새로 만든 변수는 옮길 수 없습니다";
export const DRAWN_INSIDE = "블록 안에서 그리거나 알리는 줄은 옮길 수 없습니다";
export const NO_BODY = "블록 안의 줄이 없어 옮길 수 없습니다";
export const LOOP = "반복문은 옮길 수 없습니다";
export const OWN_FUNCTION = "직접 만든 함수는 옮길 수 없습니다";
export const OWN_TYPE = "자료형 정의는 옮길 수 없습니다";
export const LIBRARY = "다른 코드(라이브러리)를 불러오는 줄은 옮길 수 없습니다";
export const TICKING = "봉 안에서도 이어지는 값(varip)은 옮길 수 없습니다";
export const CARRIED_WINDOW = "앞 봉에서 이어 계산하는 값은 여러 봉을 보는 함수에 넣을 수 없습니다";
export const CARRIED_PART = "이어 계산하는 값의 지난 값은 이름에 바로 붙인 `x[1]`, `x[2]`만 옮길 수 있습니다";
export const START_INSIDE = "처음 값이 이어 계산하는 값에 다시 달려 있어 옮길 수 없습니다";
export const MIDWAY = "아래에서 다시 바뀌는 값을 중간에 쓰는 줄은 옮길 수 없습니다";
export const COLOR = "색 값은 옮기지 않습니다";
export const TEXT = "문자열 값은 옮길 수 없습니다";
export const UNUSED = "결과를 쓰지 않는 식입니다";
export const UNREADABLE = "읽지 못한 문법입니다";

const BY_HEAD = new Map<string, string>([
  ["varip", TICKING], ["if", BLOCK], ["else", BLOCK], ["switch", BLOCK], ["for", LOOP], ["while", LOOP],
  ["method", OWN_FUNCTION], ["type", OWN_TYPE], ["enum", OWN_TYPE], ["import", LIBRARY], ["export", LIBRARY],
]);

const BY_ROOT = new Map<string, string>([
  ["strategy", TRADING], ["request", ELSEWHERE], ["ticker", ELSEWHERE],
  ["array", LISTS], ["matrix", LISTS], ["map", LISTS],
  ["box", DRAWING], ["line", DRAWING], ["label", DRAWING], ["table", DRAWING], ["linefill", DRAWING], ["polyline", DRAWING],
  ["alert", ALERT_MESSAGE], ["alertcondition", ALERT_ALONE],
  ["plotchar", SHAPES], ["plotarrow", SHAPES], ["plotcandle", SHAPES], ["plotbar", SHAPES],
  ["color", COLOR], ["str", TEXT],
  ["indicator", "`indicator` 줄은 하나만 옮깁니다"], ["study", "옛 판의 `study` 줄은 옮길 수 없습니다"],
]);

const ABSENT: readonly (readonly [RegExp, (name: string) => string])[] = [
  [/^(syminfo|timeframe|barstate|session|chart|dayofweek)(\.|$)/, (name) => `종목·시간대·봉 상태 정보(\`${name}\`)는 옮길 수 없습니다`],
  [/^(bar_index|last_bar_index)$/, (name) => `봉 번호(\`${name}\`)는 옮길 수 없습니다`],
  [/^(time|time_close|timenow|year|month|weekofyear|dayofmonth|hour|minute|second)$/, (name) => `시각 값(\`${name}\`)은 옮길 수 없습니다`],
];

export const headReason = (head: string) => BY_HEAD.get(head);

function known(name: string): string | null {
  return BY_ROOT.get(name.split(".")[0]!) ?? ABSENT.find(([pattern]) => pattern.test(name))?.[1](name) ?? null;
}

export const callReason = (name: string) => known(name) ?? `\`${name}\`와 같은 계산이 없습니다`;
export const nameReason = (name: string) => known(name) ?? `\`${name}\`라는 값을 알 수 없습니다`;
export const taintReason = (name: string) => `위에서 옮기지 못한 \`${name}\`를 씁니다`;
export const startReason = (name: string) => `아래에서 \`${name}\`를 바꾸는 줄을 옮기지 못했습니다`;
export const partnerReason = (name: string) => `함께 이어 계산하는 \`${name}\`를 바꾸는 줄을 옮기지 못했습니다`;
export const farReason = (name: string) => `이어 계산하는 값은 두 봉 앞(\`${name}[2]\`)까지만 옮길 수 있습니다`;
