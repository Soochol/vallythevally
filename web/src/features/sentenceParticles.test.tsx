import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ApiRequestError } from "../api/http";
import { importNotices } from "../lib/heatmapThemes";
import { symbolDropBadgeText } from "../stores/symbolDrag";
import { VaultSyncError } from "../vault-client/sync";
import { arrayNote } from "./array-picker/arrayShape";
import { planMinute } from "./backtest-page/minute/limits";
import { interpret } from "./backtest-page/offline";
import { Failure } from "./etf-page/EtfStates";
import { cellErrorView } from "./grid/cellError";
import { SymbolName } from "./order/SymbolName";

const dropped = (name: string, code: string) => symbolDropBadgeText("chart", { name, code, sourceWindow: null });
const minuteProblem = (from: string) => planMinute("5m", ["005930"], from, "2026-01-02", "2026-12-26")!.problems[0];
const truncated = (name: string) => importNotices({ imported: [], sameName: [], invalidName: [], overThemeLimit: [], indexDropped: [], truncated: [{ name, kept: 60, total: 70 }] })[1];
const missing = (code: string) => cellErrorView(new ApiRequestError("unknown_symbol", "없음"), code, 0).title;
const goTo = (name: string) => renderToStaticMarkup(<SymbolName code="000000" name={name} goTo={() => {}} />);
const failure = (what: string) => renderToStaticMarkup(<Failure what={what} retry={() => {}} />);

test.each([
  ["분봉 기간", minuteProblem("2026-01-06"), "시작일 2026-01-06이 끝날", minuteProblem("2026-01-05"), "시작일 2026-01-05가 끝날"],
  ["가져온 테마", truncated("로봇 부품"), "‘로봇 부품’은 종목이", truncated("반도체"), "‘반도체’는 종목이"],
  ["없는 종목", missing("000660"), "종목 000660을 찾을", missing("373222"), "종목 373222를 찾을"],
  ["종목 끌기", dropped("셀트리온", "068270"), "셀트리온(068270)으로 전환", dropped("삼성전자", "005930"), "삼성전자(005930)로 전환"],
  ["금고 저장", new VaultSyncError(503, null).message, "503으로 끝났습니다", new VaultSyncError(502, null).message, "502로 끝났습니다"],
  ["배열 안내", arrayNote("3종목", { horizontal: true, vertical: true }, "grow"), "3종목이 가려집니다", arrayNote("마지막 줄 2개", { horizontal: true, vertical: true }, "grow"), "마지막 줄 2개가 가려집니다"],
  ["말로 쓰기", interpret("거래량 3배", "", "new").understood.join(), "거래량이 20일 평균의 3배", interpret("거래대금 3배", "", "new").understood.join(), "거래대금이 20일 평균의 3배"],
  ["종목 이동", goTo("LG화학"), "LG화학으로 이동", goTo("NAVER"), "NAVER로 이동"],
  ["ETF 실패", failure("ETF 목록"), "ETF 목록을 불러오지", failure("구성 비교"), "구성 비교를 불러오지"],
])("%s 문장은 받침이 있는 말과 없는 말에 맞는 조사를 쓴다", (_place, first, withFinal, second, withoutFinal) => {
  expect(first).toContain(withFinal);
  expect(second).toContain(withoutFinal);
});
