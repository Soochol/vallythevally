export const SNIPPET_MIME = "application/x-vally-indicator-snippet";

export const FUNCTION_GROUPS = ["평균", "합과 최고·최저", "힘과 속도", "흔들림", "지난 값과 변화", "신호", "일목균형표", "매물대", "계산", "기호", "만들기"] as const;
export const MATERIAL_GROUPS = ["가격과 거래", "수급", "체결", "호가 잔량", "재무", "시각"] as const;

export type FunctionGroup = (typeof FUNCTION_GROUPS)[number];
export type MaterialGroup = (typeof MATERIAL_GROUPS)[number];
export type EntryKind = "recipe" | "material" | "function" | "syntax";

export interface DictionaryArg {
  readonly name: string;
  readonly label: string;
  readonly help: string;
  readonly initial: string;
  readonly optional: boolean;
}

export interface DictionaryEntry {
  readonly kind: EntryKind;
  readonly name: string;
  readonly ko: string;
  readonly group: FunctionGroup | MaterialGroup | "하고 싶은 것";
  readonly signature: string;
  readonly description: string;
  readonly use: string;
  readonly args: readonly DictionaryArg[];
  readonly insert: string;
  readonly example: string;
  readonly synonyms: readonly string[];
  readonly related: readonly string[];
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
  readonly view: "line" | "bar" | "above" | "below" | "fill";
  readonly values: ArrayLike<number>;
  readonly other?: ArrayLike<number>;
  readonly tones?: ArrayLike<number>;
}

export type RunExample = (source: string) => readonly ExampleSeries[];
