import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { nothingSold, VERDICT_THRESHOLDS, type NeighborCell, type ServerVerdictState, type SignalKey, type SignalTone, type VerdictReport, type VerdictSignal } from "../verdict";
import { countWord, koreanDate, percentText, signedPercentText } from "./wording";
import { wonText } from "./wonText";

export interface TrustBar {
  label: string;
  value: number;
  text: string;
  neutral?: boolean;
}

export type TrustPicture = { kind: "bars"; bars: TrustBar[] } | { kind: "grid"; cells: NeighborCell[] };

export interface TrustCheck {
  key: SignalKey;
  tone: SignalTone;
  title: string;
  text: string;
  picture: TrustPicture | null;
}

interface Input {
  result: BacktestResult;
  report: VerdictReport;
  server: ServerVerdictState | null;
}

const ORDER: Record<SignalTone, number> = { bad: 0, warn: 1, pending: 2, ok: 3 };

const UNKNOWN_TITLE: Record<SignalKey, string> = {
  oos: "떼어 둔 구간은 아직 모릅니다",
  terrain: "둘레 값은 아직 모릅니다",
  cost: "비용이 늘면 어떤지 아직 모릅니다",
  sample: "사고판 횟수를 아직 모릅니다",
  focus: "수익이 몰렸는지 아직 모릅니다",
  bear: "지수가 내릴 때는 아직 모릅니다",
};

const rateText = (fraction: number) => `${fraction < 0 ? "−" : ""}${percentText(fraction)}`;

const rateBar = (label: string, value: number): TrustBar => ({ label, value, text: signedPercentText(value) });

function waiting(server: ServerVerdictState | null): string {
  if (server?.status === "loading") return "확인하고 있습니다.";
  if (server?.status === "error") return server.message;
  return "지금 결과로는 확인할 수 없습니다.";
}

function unknown(signal: VerdictSignal, server: ServerVerdictState | null): TrustCheck {
  return { key: signal.key, tone: "pending", title: UNKNOWN_TITLE[signal.key], text: waiting(server), picture: null };
}

function outOfSample(signal: VerdictSignal, { report, server }: Input): TrustCheck {
  const segment = report.segment;
  if (signal.tone === "pending" || !segment) return unknown(signal, server);
  const title = signal.tone === "ok" ? "떼어 둔 구간에서도 벌었습니다" : segment.oosCagr < 0 ? "떼어 둔 구간에서는 잃었습니다" : "떼어 둔 구간에서는 힘이 빠졌습니다";
  const note = signal.approximate ? " 곡선을 7대 3으로 나눠 어림한 값입니다." : "";
  return {
    key: signal.key,
    tone: signal.tone,
    title,
    text: `앞 구간은 한 해 ${rateText(segment.isCagr)}, ${koreanDate(segment.splitDate)}부터 떼어 둔 구간은 한 해 ${rateText(segment.oosCagr)}였습니다.${note}`,
    picture: { kind: "bars", bars: [rateBar("앞 구간", segment.isCagr), rateBar("떼어 둔 구간", segment.oosCagr)] },
  };
}

const TERRAIN_TITLE: Record<Exclude<SignalTone, "pending">, string> = {
  ok: "숫자를 조금 바꿔도 버팁니다",
  warn: "숫자를 바꾸면 결과가 흔들립니다",
  bad: "숫자를 바꾸면 결과가 크게 달라집니다",
};

function terrain(signal: VerdictSignal, { result, report, server }: Input): TrustCheck {
  if (signal.tone === "pending" || signal.ratio === null) {
    if (result.params.length === 0) return { key: signal.key, tone: "pending", title: "바꿔 볼 숫자가 없습니다", text: "숫자를 param(기본값, 최소, 최대)로 쓰면 둘레 값도 함께 확인합니다.", picture: null };
    return unknown(signal, server);
  }
  return {
    key: signal.key,
    tone: signal.tone,
    title: TERRAIN_TITLE[signal.tone],
    text: `지금 값 둘레의 ${Math.round(signal.ratio * 100)}%가 비슷한 결과를 냈습니다. 떼어 둔 구간은 빼고 셈합니다.`,
    picture: report.neighbors ? { kind: "grid", cells: report.neighbors } : null,
  };
}

function cost(signal: VerdictSignal, { result, server }: Input): TrustCheck {
  if (signal.tone === "pending") return unknown(signal, server);
  const stressed = server?.status === "ready" ? server.data.stressed : null;
  const yearly = result.metrics.cagr !== null && stressed !== null && stressed.cagr !== null;
  const now = yearly ? result.metrics.cagr! : result.metrics.totalReturn;
  const doubled = stressed === null ? null : yearly ? stressed.cagr! : stressed.totalReturn;
  const unit = yearly ? "한 해 " : "";
  const title = signal.tone === "ok" ? "비용이 두 배여도 남습니다" : signal.tone === "warn" ? "비용이 두 배면 많이 줄어듭니다" : doubled !== null && doubled <= 0 ? "비용이 두 배면 손해입니다" : "비용이 두 배면 절반도 남지 않습니다";
  if (doubled === null) {
    const kept = Math.round((signal.ratio ?? 0) * 100);
    return { key: signal.key, tone: signal.tone, title: signal.tone === "ok" ? "비용을 빼고도 대부분 남습니다" : "비용이 수익을 많이 가져갑니다", text: `비용을 뺀 뒤에도 수익의 ${kept}%가 남았습니다. 분봉이라 어림한 값입니다.`, picture: null };
  }
  return {
    key: signal.key,
    tone: signal.tone,
    title,
    text: `지금 비용이면 ${unit}${rateText(now)}, 수수료와 밀림을 두 배로 하면 ${unit}${rateText(doubled)}입니다.`,
    picture: { kind: "bars", bars: [rateBar("지금 비용", now), rateBar("두 배", doubled)] },
  };
}

function sample(signal: VerdictSignal, { result }: Input): TrustCheck {
  const closed = result.columns.closed;
  const need = VERDICT_THRESHOLDS.sampleOk;
  const title = signal.tone === "ok" ? "판단하기에 충분히 많이 사고팔았습니다" : signal.tone === "warn" ? "사고판 횟수가 넉넉하지 않습니다" : "사고판 횟수가 적습니다";
  return {
    key: signal.key,
    tone: signal.tone,
    title,
    text: `${closed.toLocaleString("ko-KR")}번 사고팔았습니다. ${need}번은 넘어야 우연이 아니라고 볼 만합니다.`,
    picture: { kind: "bars", bars: [{ label: "매매", value: closed, text: `${closed.toLocaleString("ko-KR")}번`, neutral: true }, { label: "기준", value: need, text: `${need}번`, neutral: true }] },
  };
}

function focus(signal: VerdictSignal, { result }: Input): TrustCheck {
  if (!result.columns.profit.some((profit) => profit > 0)) return { key: signal.key, tone: signal.tone, title: "돈을 번 매매가 없습니다", text: "모든 매매가 손해이거나 본전이었습니다.", picture: null };
  const share = 1 - (signal.ratio ?? 0);
  const top = VERDICT_THRESHOLDS.focusTopN;
  const title = signal.tone === "ok" ? "몇 건에 기대지 않았습니다" : signal.tone === "warn" ? "수익이 몇 건에 몰려 있습니다" : "몇 건이 거의 다 벌었습니다";
  return {
    key: signal.key,
    tone: signal.tone,
    title,
    text: `가장 많이 번 ${top}건이 번 돈의 ${Math.round(share * 100)}%를 차지합니다.`,
    picture: { kind: "bars", bars: [{ label: `큰 ${top}건`, value: share, text: `${Math.round(share * 100)}%`, neutral: true }, { label: "나머지", value: 1 - share, text: `${Math.round((1 - share) * 100)}%`, neutral: true }] },
  };
}

function bear(signal: VerdictSignal, { result, server }: Input): TrustCheck {
  const { regime, profit } = result.columns;
  let rising = 0;
  let falling = 0;
  let fallingCount = 0;
  regime.forEach((state, index) => {
    if (state === 1) rising += profit[index] ?? 0;
    if (state !== -1) return;
    falling += profit[index] ?? 0;
    fallingCount += 1;
  });
  if (signal.tone === "pending") return { ...unknown(signal, server), text: fallingCount === 0 ? "지수가 내리던 때에 산 매매가 없습니다." : "지수 흐름을 알 수 없는 매매가 많아 확인하지 못했습니다." };
  const title = signal.tone === "ok" ? "지수가 내릴 때도 버텼습니다" : falling < 0 ? "지수가 내릴 때는 잃었습니다" : "지수가 내릴 때는 약했습니다";
  return {
    key: signal.key,
    tone: signal.tone,
    title,
    text: `지수가 오를 때 산 매매는 ${wonText(rising)}, 지수가 내릴 때 산 ${fallingCount.toLocaleString("ko-KR")}건은 ${wonText(falling)}이었습니다.`,
    picture: { kind: "bars", bars: [{ label: "오를 때", value: rising, text: wonText(rising) }, { label: "내릴 때", value: falling, text: wonText(falling) }] },
  };
}

const BUILD: Record<SignalKey, (signal: VerdictSignal, input: Input) => TrustCheck> = { oos: outOfSample, terrain, cost, sample, focus, bear };

const UNSOLD_TITLE: Partial<Record<SignalKey, string>> = {
  sample: "아직 판 거래가 없습니다",
  focus: "수익이 몰렸는지는 팔아야 압니다",
  bear: "지수가 내릴 때는 팔아야 압니다",
};

function built(signal: VerdictSignal, input: Input): TrustCheck {
  const title = nothingSold(input.result) ? UNSOLD_TITLE[signal.key] : undefined;
  return title === undefined ? BUILD[signal.key](signal, input) : { key: signal.key, tone: "pending", title, text: "산 종목을 아직 하나도 팔지 않았습니다.", picture: null };
}

export function trustChecks(input: Input): TrustCheck[] {
  return input.report.signals.map((signal) => built(signal, input)).sort((a, b) => ORDER[a.tone] - ORDER[b.tone]);
}

export function trustTitle(checks: ReadonlyArray<Pick<TrustCheck, "tone">>): string {
  const total = countWord(checks.length);
  const passed = checks.filter((check) => check.tone === "ok").length;
  const pending = checks.filter((check) => check.tone === "pending").length;
  if (pending === checks.length) return `${total} 가지를 확인하고 있습니다`;
  if (passed === checks.length) return `${total} 가지를 모두 통과했습니다`;
  const rest = pending > 0 ? `, ${countWord(pending)} 가지는 아직 모릅니다` : "";
  if (passed === 0) return pending > 0 ? `통과한 것이 없고${rest}` : `${total} 가지 가운데 통과한 것이 없습니다`;
  return pending > 0 ? `${total} 가지 가운데 ${countWord(passed)} 가지를 통과했고${rest}` : `${total} 가지 가운데 ${countWord(passed)} 가지를 통과했습니다`;
}

export function trustAdvice(checks: ReadonlyArray<Pick<TrustCheck, "tone">>): string | null {
  const passed = checks.filter((check) => check.tone === "ok").length;
  const pending = checks.filter((check) => check.tone === "pending").length;
  if (pending === checks.length) return null;
  if (passed >= 5) return "지난 자료에 우연히 맞았을 가능성은 낮은 편입니다. 앞으로도 번다는 뜻은 아닙니다.";
  if (!checks.some((check) => check.tone === "bad" || check.tone === "warn")) return null;
  if (passed >= 3) return "통과하지 못한 것부터 앞에 두었습니다. 그것부터 고쳐 보세요.";
  return "이 숫자로는 믿기 어렵습니다. 전략을 바꾸거나 숫자를 다시 고르세요.";
}
