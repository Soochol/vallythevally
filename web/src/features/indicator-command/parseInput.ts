import { isTechnical, KIND_ORDER, KINDS, specName, validateNonTechnicalSpec, type IndicatorKind } from "../../chart/indicators/kinds";
import { checkForm, formFromSpec, type FieldError, type SpecForm } from "../indicator-dialog/indicatorForm";
import { highlight, normalizeQuery } from "../search/highlight";

const ALIASES: Record<IndicatorKind, readonly string[]> = {
  ma: ["이동평균", "이평", "ma", "sma", "ema", "지수이평"],
  bollinger: ["볼린저 밴드", "볼밴", "bb", "bollinger"],
  ichimoku: ["일목균형표", "일목", "ichimoku"],
  anchoredVwap: ["기준점 VWAP", "AVWAP", "vwap", "기준점"],
  volumeProfile: ["매물대", "VRVP", "volume profile", "프로파일"],
  tapeVelocity: ["체결강도 & 체결속도", "체결속도", "체결강도", "TPS", "tape"],
  foreignBrokerFlow: ["외국계 추정 순매수", "외국계", "외국계순매수", "거래원"],
  volume: ["거래량", "volume", "vol"],
  tradedValue: ["거래대금", "대금", "traded value"],
  rsi: ["RSI", "상대강도지수"],
  macd: ["MACD"],
  stochSlow: ["스토캐스틱 슬로우", "스토캐스틱", "stoch", "stochastic"],
  tickCvd: ["계층별 CVD", "CVD", "틱CVD", "체결강도", "고래"],
  programFlow: ["프로그램 수급", "프로그램 순매수", "프로그램", "프로그램매매", "program"],
  foreignFlow: ["외국인 순매수", "외국인", "외인", "외국인수급", "foreign"],
  institutionFlow: ["기관 순매수", "기관", "기관수급", "institution"],
  quoteTotals: ["총잔량", "호가잔량", "호가"],
  quoteRatio: ["호가비", "잔량비", "매도매수비", "호가"],
  quoteDepth: ["호가 잔량 히트맵", "호가히트맵", "히트맵", "호가"],
  freshWall: ["새 호가 벽", "호가벽", "호가 벽", "새 벽", "fresh wall"],
  revenue: ["매출액", "매출", "revenue"],
  operating_income: ["영업이익", "operating income"],
  owner_roe: ["지배주주 ROE", "지배주주", "roe"],
  investing_cash_flow: ["투자활동 현금흐름", "투자현금흐름", "icf"],
  dps: ["DPS", "주당배당금", "배당"],
  debt_ratio: ["부채비율", "debt"],
  custom: [],
};

export interface IndicatorCandidate {
  kind: IndicatorKind;
  label: string;
  form: SpecForm;
  errors: FieldError[];
}

export function parseIndicatorInput(input: string): IndicatorCandidate[] {
  const trimmed = input.trim();
  const numeric = /^(.*?)([+-]?(?:\d|\.\d).*)$/.exec(trimmed);
  let name = numeric?.[1]?.trim() ?? trimmed;
  let parameters = numeric?.[2] ?? "";
  if (numeric && name === "") return [];
  let query = normalizeQuery(name);
  const exact = KIND_ORDER.filter((kind) => ALIASES[kind].some((alias) => normalizeQuery(alias) === query));
  let matches = exact.length ? exact : KIND_ORDER.filter((kind) => ALIASES[kind].some((alias) => highlight(alias, query).some((part) => part.match)));
  if (query === "") matches = KIND_ORDER;
  if (!numeric && matches.length === 0) {
    const prefix = KIND_ORDER.flatMap((kind) => ALIASES[kind].map((alias) => ({ kind, alias })))
      .filter(({ alias }) => trimmed.toUpperCase().startsWith(`${alias.toUpperCase()} `)).sort((a, b) => b.alias.length - a.alias.length)[0];
    if (prefix) { name = prefix.alias; parameters = trimmed.slice(name.length).trim(); query = normalizeQuery(name); matches = [prefix.kind]; }
  }
  return matches.map((kind) => {
    const form = formFromSpec(KINDS[kind].defaults);
    if (kind === "ma" && ["EMA", "지수이평"].includes(query)) form.text.method = "ema";
    const fields = KINDS[kind].fields.filter((field) => field.type === "int" || field.type === "float" || field.type === "optionalInt");
    const values = parameters === "" ? [] : parameters.split(/[\s,]+/);
    const errors: FieldError[] = values.length > fields.length ? [{ field: "", message: `숫자는 ${fields.length}개까지 입력하세요.` }] : [];
    values.slice(0, fields.length).forEach((value, i) => {
      const field = fields[i]!;
      form.text[field.key] = value;
      if (field.type === "optionalInt") form.enabled[field.key] = true;
      const valid = field.type === "float" ? Number(value) > 0 && Number.isFinite(Number(value)) : /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
      if (!valid) errors.push({ field: field.key, message: field.type === "float" ? "0보다 큰 수를 입력하세요." : "1부터 65535까지의 정수를 입력하세요." });
    });
    const checked = checkForm(form, (spec) => (isTechnical(spec) ? { ok: true } : validateNonTechnicalSpec(spec)));
    if (errors.length === 0 && !checked.ok) errors.push(...checked.errors);
    return { kind, label: checked.spec ? specName(checked.spec) : KINDS[kind].label, form, errors };
  });
}
