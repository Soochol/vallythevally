export const SNIPPET_MIME = "application/x-vally-indicator-snippet";

export const RECIPE_GROUPS = ["평균과 추세", "거래와 수급", "평균 단가와 매물", "흔들림과 과열", "위치와 비교"] as const;
export const FUNCTION_GROUPS = ["평균", "합과 최고·최저", "힘과 속도", "흔들림", "지난 값과 변화", "신호", "일목균형표", "매물대", "계산", "기호", "만들기"] as const;
export const MATERIAL_GROUPS = ["가격과 거래", "수급", "체결", "호가 잔량", "재무", "시각"] as const;

export const TRADING_GROUPS = ["사고팔기", "전략 설정", "종목끼리 견주기"] as const;

export type TradingGroup = (typeof TRADING_GROUPS)[number];
export type RecipeGroup = (typeof RECIPE_GROUPS)[number];
export type FunctionGroup = (typeof FUNCTION_GROUPS)[number];
export type MaterialGroup = (typeof MATERIAL_GROUPS)[number];
export type EntryKind = "recipe" | "material" | "function" | "syntax";

export interface DictionaryArg {
  readonly name: string;
  readonly label: string;
  readonly help: string;
  readonly initial: string;
  readonly optional: boolean;
  readonly step?: number;
}

export interface DictionaryEntry {
  readonly kind: EntryKind;
  readonly name: string;
  readonly ko: string;
  readonly group: FunctionGroup | MaterialGroup | RecipeGroup | TradingGroup;
  readonly signature: string;
  readonly description: string;
  readonly note?: string;
  readonly args: readonly DictionaryArg[];
  readonly variadic?: boolean;
  readonly insert: string;
  readonly example: string;
  readonly synonyms: readonly string[];
  readonly covers: readonly string[];
  readonly condition: boolean;
  readonly onPrice: boolean;
}

export interface UnavailableEntry {
  readonly name: string;
  readonly ko: string;
  readonly reason: string;
}

export interface ExampleSeries {
  readonly label: string;
  readonly view: "line" | "bar" | "above" | "below" | "fill" | "background" | "bar_color" | "number";
  readonly values: ArrayLike<number>;
  readonly other?: ArrayLike<number>;
  readonly tones?: ArrayLike<number>;
}

export type RunExample = (source: string) => readonly ExampleSeries[];
