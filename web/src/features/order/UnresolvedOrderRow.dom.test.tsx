// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FORBIDDEN_PUBLIC_COPY } from "../../lib/publicCopy";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { UnresolvedLine } from "../../orders/order/unresolved";
import { type OrderCandidate, UnresolvedOrderRow } from "./UnresolvedOrderRow";
import { UNRESOLVED_ABSENT_ARM_MS, UNRESOLVED_FORBIDDEN_WORDS, UNRESOLVED_TEXTS } from "./unresolvedText";

resetDomAfterEach();

const KEY = "order-key-0000000001";
const base: UnresolvedLine = { key: KEY, accountRef: "kiwoom:5000000100", stage: "checking", closed: null, by: null, symbol: "005930", side: "buy", quantity: 3, price: 71_500 };
const candidate = (orderNo: string, filled = false): OrderCandidate => ({ orderNo, quantity: 3, price: 71_500, filled });

function mount(line: UnresolvedLine, overrides: { candidates?: () => Promise<readonly OrderCandidate[]>; onResolve?: (key: string, orderNo: string | null) => Promise<boolean>; onResolveOutside?: (key: string) => Promise<boolean>; onDismiss?: (key: string) => void } = {}) {
  const onResolve = overrides.onResolve ?? vi.fn(() => Promise.resolve(true));
  const onResolveOutside = overrides.onResolveOutside ?? vi.fn(() => Promise.resolve(true));
  const onDismiss = overrides.onDismiss ?? vi.fn();
  const candidates = overrides.candidates ?? vi.fn(() => Promise.resolve([candidate("0000701"), candidate("0000702", true)]));
  renderWithProviders(<ul><UnresolvedOrderRow line={line} candidates={candidates} onResolve={onResolve} onResolveOutside={onResolveOutside} onDismiss={onDismiss} /></ul>);
  return { onResolve, onResolveOutside, onDismiss, candidates };
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

test("확인 중 줄은 돌아가는 표시와 문구만 보이고 확정 단추는 없다", () => {
  mount(base);
  expect(screen.getByTestId("unresolved-checking").textContent).toBe("결과 확인 중");
  expect(screen.getByTestId("unresolved-order-row").textContent).toContain("매수 005930 3주 · 71,500원");
  expect(screen.queryByTestId("unresolved-confirm-placed")).toBeNull();
  expect(screen.queryByTestId("unresolved-confirm-absent")).toBeNull();
});

test("자동 확정은 주문번호나 주문되지 않음을 보이고, 사용자가 확정한 줄은 그렇게 적는다", () => {
  const { onDismiss } = mount({ ...base, stage: "resolved", closed: { kind: "placed", orderNo: "0000555" }, by: "probe" });
  expect(screen.getByTestId("unresolved-result").textContent).toBe("주문됨 · 0000555");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(onDismiss).toHaveBeenCalledWith(KEY);
});

test("주문되지 않음과 사용자 확정 문구", () => {
  mount({ ...base, stage: "resolved", closed: { kind: "not_placed" }, by: "user" });
  expect(screen.getByTestId("unresolved-result").textContent).toBe("주문되지 않음 · 사용자가 확정함");
});

test("다른 기기 주문의 [확인했어요]는 주문되지 않음이 아니라 확인함으로 그린다 (Q2)", () => {
  mount({ ...base, stage: "resolved", closed: { kind: "acknowledged" }, by: "user" });
  expect(screen.getByTestId("unresolved-result").textContent).toBe("확인함");
});

test("접수됐는데 기록을 마치는 중인 줄은 기록 중 문구만 보이고 확정 단추가 없다", () => {
  mount({ ...base, stage: "recording" });
  expect(screen.getByTestId("unresolved-recording").textContent).toBe("주문은 접수되었습니다. 기록을 마치는 중입니다.");
  expect(screen.queryByTestId("unresolved-confirm-placed")).toBeNull();
});

test("수동 줄은 안내와 단추 둘을 보이고, 후보를 고르면 그 주문번호로 확정한다", async () => {
  const { onResolve } = mount({ ...base, stage: "manual" });
  expect(screen.getByTestId("unresolved-manual-note").textContent).toBe("결과를 확인하지 못했습니다. 미체결·체결 내역을 보고 정해 주세요");
  fireEvent.click(screen.getByTestId("unresolved-confirm-placed"));
  const options = await screen.findAllByTestId("unresolved-candidate");
  expect(options.map((option) => option.textContent)).toEqual(["0000701 · 3주 · 71,500원 · 미체결", "0000702 · 3주 · 71,500원 · 체결"]);
  fireEvent.click(options[1]!);
  await waitFor(() => expect(onResolve).toHaveBeenCalledWith(KEY, "0000702"));
});

test("후보가 없으면 허용된 주문번호 문자만 받는 칸을 보이고 입력한 번호로 확정한다", async () => {
  const { onResolve } = mount({ ...base, stage: "manual" }, { candidates: () => Promise.resolve([]) });
  fireEvent.click(screen.getByTestId("unresolved-confirm-placed"));
  const input = await screen.findByTestId("unresolved-manual-no");
  const submit = screen.getByRole("button", { name: "확정" });
  expect((submit as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(input, { target: { value: "ord_12a3-4 !@" } });
  expect((input as HTMLInputElement).value).toBe("ord_12a3-4");
  fireEvent.click(submit);
  await waitFor(() => expect(onResolve).toHaveBeenCalledWith(KEY, "ord_12a3-4"));
});

test("주문 안 됨으로 확정은 2초 안에 한 번 더 눌러야 보내고, 2초가 지나면 처음으로 돌아간다", async () => {
  const { onResolve } = mount({ ...base, stage: "manual" });
  const absent = () => screen.getByTestId("unresolved-confirm-absent");
  fireEvent.click(absent());
  expect(absent().textContent).toBe("한 번 더 눌러 확정");
  expect(onResolve).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(UNRESOLVED_ABSENT_ARM_MS));
  expect(absent().textContent).toBe("주문 안 됨으로 확정");
  fireEvent.click(absent());
  fireEvent.click(absent());
  await waitFor(() => expect(onResolve).toHaveBeenCalledWith(KEY, null));
  expect(onResolve).toHaveBeenCalledTimes(1);
});

test("확정이 실패하면 수동으로 남고 다시 시도하라는 문구를 보인다", async () => {
  mount({ ...base, stage: "manual" }, { onResolve: () => Promise.resolve(false) });
  fireEvent.click(screen.getByTestId("unresolved-confirm-absent"));
  fireEvent.click(screen.getByTestId("unresolved-confirm-absent"));
  expect((await screen.findByTestId("unresolved-failed")).textContent).toBe("확정을 기록하지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
  expect(screen.getByTestId("unresolved-confirm-absent").textContent).toBe("주문 안 됨으로 확정");
});

test("엔진 밖 주문 줄은 안내와 확인했어요 단추를 보이고 누르면 서버 직접 확정을 부른다", async () => {
  const { onResolveOutside, onResolve } = mount({ ...base, stage: "outside" });
  expect(screen.getByTestId("unresolved-outside-note").textContent).toBe("다른 기기에서 낸 주문입니다. 증권사 앱에서 접수 여부를 확인한 뒤 눌러 주세요.");
  const confirm = screen.getByTestId("unresolved-confirm-outside");
  expect(confirm.textContent).toBe("확인했어요");
  fireEvent.click(confirm);
  await waitFor(() => expect(onResolveOutside).toHaveBeenCalledWith(KEY));
  expect(onResolve).not.toHaveBeenCalled();
});

test("엔진 밖 주문 확정이 실패하면 다시 시도 문구를 보인다", async () => {
  mount({ ...base, stage: "outside" }, { onResolveOutside: () => Promise.resolve(false) });
  fireEvent.click(screen.getByTestId("unresolved-confirm-outside"));
  expect((await screen.findByTestId("unresolved-failed")).textContent).toBe("확정을 기록하지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
});

test("새 문구에는 증권사 이름·코드·점검·장애·게이트웨이 표현이 없고 공용 금지어 상수를 쓴다", () => {
  expect(UNRESOLVED_FORBIDDEN_WORDS).toBe(FORBIDDEN_PUBLIC_COPY);
  for (const text of UNRESOLVED_TEXTS) expect(text).not.toMatch(UNRESOLVED_FORBIDDEN_WORDS);
});

test("B8: 후보 조회가 실패하면 후보 없음 대신 실패 안내와 다시 시도 단추를 보이고 다시 누르면 복구한다", async () => {
  let attempt = 0;
  const candidates = vi.fn(async () => {
    attempt += 1;
    if (attempt === 1) throw new Error("network");
    return [candidate("0000801")];
  });
  mount({ ...base, stage: "manual" }, { candidates });
  fireEvent.click(screen.getByTestId("unresolved-confirm-placed"));
  expect(await screen.findByTestId("unresolved-candidates-failed")).toBeTruthy();
  expect(screen.queryByTestId("unresolved-manual-no")).toBeNull();

  fireEvent.click(screen.getByTestId("unresolved-candidates-retry"));
  const options = await screen.findAllByTestId("unresolved-candidate");
  expect(options.map((option) => option.textContent)).toEqual(["0000801 · 3주 · 71,500원 · 미체결"]);
});

test("B8: 후보 조회가 진행 중일 때는 단추를 잠가 중복 조회를 막는다", async () => {
  let resolveCandidates!: (items: readonly OrderCandidate[]) => void;
  const candidates = vi.fn(() => new Promise<readonly OrderCandidate[]>((resolve) => {
    resolveCandidates = resolve;
  }));
  mount({ ...base, stage: "manual" }, { candidates });

  const confirmPlaced = screen.getByTestId("unresolved-confirm-placed") as HTMLButtonElement;
  const confirmAbsent = screen.getByTestId("unresolved-confirm-absent") as HTMLButtonElement;
  fireEvent.click(confirmPlaced);
  expect(confirmPlaced.disabled).toBe(true);
  expect(confirmAbsent.disabled).toBe(true);
  fireEvent.click(confirmPlaced);
  expect(candidates).toHaveBeenCalledTimes(1);

  resolveCandidates([candidate("0000802")]);
  expect(await screen.findAllByTestId("unresolved-candidate")).toHaveLength(1);
  expect(confirmPlaced.disabled).toBe(false);
});
