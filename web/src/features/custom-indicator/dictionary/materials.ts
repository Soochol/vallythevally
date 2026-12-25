import type { DictionaryEntry, MaterialGroup } from "./types";

function material(name: string, ko: string, group: MaterialGroup, description: string, use: string, synonyms: string, related: readonly string[], onPrice: boolean, view = `plot(${name}, "${ko}")`): DictionaryEntry {
  return { kind: "material", name, ko, group, signature: name, description, use, args: [], insert: name, example: view, synonyms: synonyms.split(" "), related, covers: [name], condition: false, onPrice };
}

export const MATERIALS: readonly DictionaryEntry[] = [
  material("close", "종가", "가격과 거래", "봉이 끝난 가격입니다. 지금 만들어지는 봉에서는 현재가입니다.", "대부분의 계산에 이 값을 씁니다.", "현재가 가격 마지막", ["open", "high", "low"], false),
  material("open", "시가", "가격과 거래", "봉이 시작한 가격입니다.", "양봉과 음봉을 가를 때 씁니다.", "시작가 가격", ["close"], true),
  material("high", "고가", "가격과 거래", "봉에서 가장 높았던 가격입니다.", "신고가를 볼 때 씁니다.", "고점 가격", ["low", "highest"], true),
  material("low", "저가", "가격과 거래", "봉에서 가장 낮았던 가격입니다.", "저점과 지지선을 볼 때 씁니다.", "저점 가격", ["high", "lowest"], true),
  material("volume", "거래량", "가격과 거래", "사고판 주식 수입니다.", "평소보다 거래가 많은지 볼 때 씁니다.", "거래 주식수", ["value"], false),
  material("value", "거래대금", "가격과 거래", "사고판 금액입니다. 단위는 원입니다. 지표에서는 종가 × 거래량으로 셈합니다.", "다른 종목과 견주거나 수급 비율을 낼 때 씁니다.", "대금 금액 거래", ["volume"], false),
  material("program_net", "프로그램 순매수", "수급", "프로그램이 산 금액에서 판 금액을 뺀 값입니다. 단위는 원이고, 자료가 있는 날부터 나옵니다.", "프로그램이 사는지 파는지 볼 때 씁니다.", "프로그램 순매수 수급 매매", ["sum"], false),
];
