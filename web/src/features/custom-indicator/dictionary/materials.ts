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
  material("program_day", "프로그램 당일 누적", "수급", "프로그램 순매수를 그날 처음부터 더한 값입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "오늘 프로그램이 얼마나 쌓아 왔는지 볼 때 씁니다.", "프로그램 누적 당일 순매수", ["program_net", "cum"], false),
  material("program_qty", "프로그램 순매수 수량", "수급", "프로그램이 산 주식 수에서 판 주식 수를 뺀 값입니다.", "금액 대신 주식 수로 견줄 때 씁니다.", "프로그램 수량 주식수 순매수", ["program_net", "program_qty_day"], false),
  material("program_qty_day", "프로그램 수량 당일 누적", "수급", "프로그램 순매수 수량을 그날 처음부터 더한 값입니다. 1분~60분 봉에서만 나옵니다.", "오늘 쌓인 수량을 볼 때 씁니다.", "프로그램 수량 누적 당일", ["program_qty", "program_day"], false),
  material("program_share", "프로그램 비중", "수급", "거래대금에서 프로그램 매매가 차지하는 비율입니다. 단위는 %입니다.", "프로그램이 그 종목을 얼마나 움직이는지 볼 때 씁니다.", "프로그램 비중 비율 퍼센트", ["program_net"], false),
  material("foreign_net", "외국인 순매수", "수급", "외국인이 산 금액에서 판 금액을 뺀 값입니다. 순매수 수량 × 종가로 셈하고 단위는 원입니다. 일봉보다 긴 봉에서만 나옵니다.", "외국인이 며칠째 사는지, 얼마나 쌓았는지 볼 때 씁니다. 주식 수는 foreign_net / close입니다.", "외국인 외인 순매수 수급", ["institution_net", "cum"], false),
  material("institution_net", "기관 순매수", "수급", "기관이 산 금액에서 판 금액을 뺀 값입니다. 순매수 수량 × 종가로 셈하고 단위는 원입니다. 일봉보다 긴 봉에서만 나옵니다.", "외국인과 기관이 함께 사는지 볼 때 씁니다.", "기관 순매수 수급 투신 연기금", ["foreign_net", "cum"], false),
  material("foreign_broker_net", "외국계 순매수", "수급", "외국계 증권사 창구로 산 수량에서 판 수량을 뺀 추정값입니다. 단위는 주이고 1분~60분 봉에서만 나옵니다.", "장중에 외국계 창구의 움직임을 볼 때 씁니다.", "외국계 창구 거래원 추정 순매수", ["foreign_broker_day"], false),
  material("foreign_broker_day", "외국계 당일 누적", "수급", "외국계 창구의 추정 순매수를 그날 처음부터 더한 값입니다. 단위는 주이고 1분~60분 봉에서만 나옵니다.", "오늘 외국계 창구에 쌓인 수량을 볼 때 씁니다.", "외국계 창구 누적 당일", ["foreign_broker_net"], false),
  material("whale_day", "초대형 체결 누적", "수급", "한 번에 1억 원 이상 체결된 거래의 순매수를 그날 처음부터 더한 값입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "큰돈이 오늘 사는 쪽인지 볼 때 씁니다.", "고래 큰손 초대형 CVD 누적", ["large_day", "retail_day"], false),
  material("large_day", "대형 체결 누적", "수급", "한 번에 3천만 원 이상 1억 원 미만 체결된 거래의 순매수를 그날 처음부터 더한 값입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "초대형 체결과 같은 쪽으로 움직이는지 볼 때 씁니다.", "대형 큰손 CVD 누적", ["whale_day", "mid_day"], false),
  material("mid_day", "중형 체결 누적", "수급", "한 번에 5백만 원 이상 3천만 원 미만 체결된 거래의 순매수를 그날 처음부터 더한 값입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "중간 크기 체결의 방향을 볼 때 씁니다.", "중형 CVD 누적", ["large_day", "retail_day"], false),
  material("retail_day", "소형 체결 누적", "수급", "한 번에 5백만 원 미만 체결된 거래의 순매수를 그날 처음부터 더한 값입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "큰돈과 작은 돈이 반대로 가는지 볼 때 씁니다.", "소형 개미 개인 CVD 누적", ["whale_day", "mid_day"], false),
  material("trade_speed", "체결속도", "체결", "1초에 체결된 건수입니다. 1분~60분 봉에서만 나옵니다.", "거래가 갑자기 몰리는 때를 찾을 때 씁니다.", "체결 속도 빠르기 건수 TPS", ["trade_amount", "trade_strength"], false),
  material("trade_amount", "체결대금", "체결", "그 봉에서 체결된 금액입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "봉마다 얼마나 거래됐는지 볼 때 씁니다.", "체결 대금 금액", ["trade_speed", "value"], false),
  material("buy_ratio", "매수 비율", "체결", "체결된 금액 가운데 매수 체결이 차지하는 비율입니다. 단위는 %이고 1분~60분 봉에서만 나옵니다.", "50보다 크면 사는 쪽이 더 급한 봉입니다.", "매수 우위 비율 체결", ["trade_strength"], false),
  material("trade_strength", "체결강도", "체결", "매도 체결을 100으로 볼 때 매수 체결의 크기입니다. 단위는 %이고 1분~60분 봉에서만 나옵니다.", "100보다 크면 매수 체결이 더 많습니다.", "체결 강도 매수 매도", ["buy_ratio"], false),
  material("ask_total", "매도 총잔량", "호가 잔량", "호가창에 쌓인 매도 주문 수량의 합입니다. 단위는 주이고 1분~60분 봉에서만 나옵니다.", "위에 팔려는 물량이 얼마나 쌓였는지 볼 때 씁니다.", "매도 잔량 호가 총잔량", ["bid_total", "ask_total_won"], false),
  material("bid_total", "매수 총잔량", "호가 잔량", "호가창에 쌓인 매수 주문 수량의 합입니다. 단위는 주이고 1분~60분 봉에서만 나옵니다.", "아래에 사려는 물량이 얼마나 쌓였는지 볼 때 씁니다.", "매수 잔량 호가 총잔량", ["ask_total", "bid_total_won"], false),
  material("ask_total_won", "매도 총잔량 금액", "호가 잔량", "호가창에 쌓인 매도 주문의 금액 합입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "거래대금과 견줄 때 씁니다.", "매도 잔량 금액 호가", ["ask_total", "bid_total_won"], false),
  material("bid_total_won", "매수 총잔량 금액", "호가 잔량", "호가창에 쌓인 매수 주문의 금액 합입니다. 단위는 원이고 1분~60분 봉에서만 나옵니다.", "거래대금과 견줄 때 씁니다.", "매수 잔량 금액 호가", ["bid_total", "ask_total_won"], false),
  material("revenue", "매출액", "재무", "그 분기나 그해의 매출액입니다. 분기봉과 년봉에서만 나옵니다.", "매출이 느는지 볼 때 씁니다.", "매출 실적 재무", ["operating_income"], false),
  material("operating_income", "영업이익", "재무", "그 분기나 그해의 영업이익입니다. 분기봉과 년봉에서만 나옵니다.", "영업이익률은 operating_income / revenue * 100입니다.", "영업이익 실적 재무 이익률", ["revenue"], false, 'plot(operating_income, "영업이익")'),
  material("owner_roe", "지배주주 ROE", "재무", "지배주주 순이익을 지배주주 자본으로 나눈 비율입니다. 단위는 %이고 분기봉과 년봉에서만 나옵니다.", "자본으로 이익을 얼마나 잘 내는지 볼 때 씁니다.", "ROE 자기자본이익률 재무", ["operating_income", "debt_ratio"], false),
  material("investing_cash_flow", "투자활동 현금흐름", "재무", "투자에 쓰거나 투자에서 돌아온 현금입니다. 분기봉과 년봉에서만 나옵니다.", "회사가 투자를 늘리는 때를 볼 때 씁니다. 투자를 늘리면 값이 내려갑니다.", "현금흐름 투자 재무", ["operating_income"], false),
  material("dps", "주당 배당금", "재무", "한 주에 준 배당금입니다. 단위는 원이고 년봉에서만 나옵니다.", "배당수익률은 dps / close * 100입니다.", "배당 DPS 배당금 재무", ["revenue"], false),
  material("debt_ratio", "부채비율", "재무", "부채를 자본으로 나눈 비율입니다. 단위는 %이고 분기봉과 년봉에서만 나옵니다.", "빚이 많은 회사인지 볼 때 씁니다.", "부채 비율 재무 안정성", ["owner_roe"], false),
  material("time", "봉의 시각", "시각", "봉이 시작한 한국 시각을 숫자로 쓴 값입니다. 2026년 12월 26일 9시 5분이면 202612260905입니다.", "정한 날부터 계산할 때 씁니다. 하루 안의 시각만 볼 때는 time % 10000입니다.", "시간 날짜 시각 기준점", ["cum"], false, 'plot(cum(volume if time >= 202506020000 else 0), "6월 2일부터 거래량")'),
];
