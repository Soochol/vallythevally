import { type ActionKeys, keyCapsLabel, periodActionId } from "../../lib/hotkeys";

type TipWord = string | { readonly action: string } | { readonly press: string };

export type TipGroup = "차트" | "창" | "찾기와 목록" | "주문과 복기";

interface TipDef {
  readonly id: string;
  readonly group: TipGroup;
  readonly when: string;
  readonly say: readonly TipWord[];
}

export const TIPS = [
  { id: "minute-keys", group: "차트", when: "분봉 메뉴를 마우스로 세 번 연 뒤", say: ["분봉은 숫자 키로 바로 바꿉니다", { action: periodActionId("1m") }, { action: periodActionId("3m") }, { action: periodActionId("5m") }] },
  { id: "legend-drag", group: "차트", when: "지표 설정을 열어 숫자만 고친 뒤", say: ["범례의 숫자를 좌우로 끌면 바로 바뀝니다"] },
  { id: "straight-line", group: "차트", when: "추세선을 처음 그린 뒤", say: [{ press: "Shift" }, "누르고 그리면 45°로 맞춰집니다"] },
  { id: "keep-drawing", group: "차트", when: "같은 그리기 도구를 세 번 이어 고른 뒤", say: [{ action: "keepDrawing" }, "켜 두면 이어서 그립니다"] },
  { id: "book-replay", group: "차트", when: "종목 분봉을 처음 연 뒤", say: ["이 단추로 장중 호가를 되감아 봅니다"] },
  { id: "back-to-live", group: "차트", when: "차트를 과거로 멀리 옮긴 뒤", say: [{ action: "jumpLive" }, "누르면 지금으로 돌아옵니다"] },
  { id: "pick-date", group: "차트", when: "날짜를 찾느라 차트를 여러 번 끈 뒤", say: [{ action: "jumpCalendar" }, "누르면 달력에서 고릅니다"] },
  { id: "undo-close", group: "창", when: "창을 처음 닫은 뒤", say: ["닫은 창은", { press: "Ctrl Z" }, "누르면 돌아옵니다"] },
  { id: "resize-alone", group: "창", when: "맞닿은 창의 경계를 처음 끈 뒤", say: [{ press: "Alt" }, "누르고 끌면 잡은 창만 바뀝니다"] },
  { id: "tuck-window", group: "창", when: "닫은 창을 곧바로 다시 더한 뒤", say: ["창을 화면 아래 끝에 놓으면 잠깐 넣어 둡니다"] },
  { id: "swap-windows", group: "창", when: "두 창을 차례로 옮긴 뒤", say: ["다른 창의 머리에 놓으면 서로 자리를 바꿉니다"] },
  { id: "open-overview", group: "창", when: "레이아웃을 세 번 바꾼 뒤", say: [{ action: "overview" }, "누르면 레이아웃이 한눈에 펼쳐집니다"] },
  { id: "link-windows", group: "창", when: "두 창의 종목을 똑같이 따로 바꾼 뒤", say: ["창 머리의 숫자를 같게 하면 종목이 함께 바뀝니다"] },
  { id: "symbol-set", group: "창", when: "한 차트에서 두 종목을 번갈아 본 뒤", say: ["종목을 화면 왼쪽이나 아래에 놓으면 창 한 벌이 더 생깁니다"] },
  { id: "search-key", group: "찾기와 목록", when: "종목 찾기를 마우스로 세 번 연 뒤", say: [{ action: "search" }, "누르면 바로 열립니다"] },
  { id: "watch-top", group: "찾기와 목록", when: "관심종목 줄을 맨 위로 세 번 끈 뒤", say: ["줄을 고르고", { action: "watchMoveTop" }, "누르면 맨 위로 갑니다"] },
  { id: "screener-or", group: "찾기와 목록", when: "조건을 둘 이상 넣었는데 결과가 없을 때", say: ["조건 사이의 “그리고”를 누르면 “또는”으로 바뀝니다"] },
  { id: "search-past", group: "찾기와 목록", when: "조건검색에서 과거 검색 단추를 세 번 누른 뒤", say: [{ press: "Ctrl Enter" }, "누르면 바로 검색합니다"] },
  { id: "amend-order", group: "주문과 복기", when: "주문을 취소하고 다른 가격에 다시 낸 뒤", say: ["주문 칸을 끌면 가격만 정정됩니다"] },
  { id: "next-trade", group: "주문과 복기", when: "복기를 저장하고 다음 매매를 세 번 연 뒤", say: [{ press: "Ctrl Enter" }, "누르면 저장하고 다음으로 갑니다"] },
] as const satisfies readonly TipDef[];

export type TipId = (typeof TIPS)[number]["id"];
export type Tip = TipDef & { readonly id: TipId };

export const TIP_IDS: readonly TipId[] = TIPS.map((tip) => tip.id);
export const tipOf = (id: TipId): Tip => TIPS.find((tip) => tip.id === id)!;

export const TIP_ACTIONS: ReadonlyMap<string, TipId> = new Map<string, TipId>([
  ...TIPS.flatMap((tip) => (tip.say as readonly TipWord[]).flatMap((word) => (typeof word === "object" && "action" in word ? [[word.action, tip.id] as const] : []))),
  ["bookReplay", "book-replay"],
]);

export interface SpokenWord {
  readonly kind: "text" | "key";
  readonly text: string;
}

export function spokenTip(tip: Tip, keys: ActionKeys): readonly SpokenWord[] | null {
  const words: SpokenWord[] = [];
  let unbound = 0;
  let bound = 0;
  for (const word of tip.say) {
    if (typeof word === "string") words.push({ kind: "text", text: word });
    else if ("press" in word) words.push({ kind: "key", text: word.press });
    else {
      const key = keys[word.action]?.[0];
      if (key === undefined) unbound += 1;
      else {
        bound += 1;
        words.push({ kind: "key", text: keyCapsLabel(key) });
      }
    }
  }
  return unbound > 0 && bound === 0 ? null : words;
}
