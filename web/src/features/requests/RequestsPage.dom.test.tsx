// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router";
import { beforeEach, expect, test } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ERROR_REPORT_STATE } from "./composeState";
import { RequestsPage } from "./RequestsPage";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: { state: "local_only" } });
  stubFetch(() => Response.json({ items: [], unreadCount: 0 }));
});

function Entry() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => void navigate("/requests", { state: ERROR_REPORT_STATE })}>오류 신고</button>;
}

const open = (state: unknown = null) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[{ pathname: "/requests", state }]}>
        <Entry />
        <RequestsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

const chosen = (name: string) => screen.getByRole("radio", { name }).getAttribute("aria-checked");

test("오류 신고로 들어오면 종류가 오류로 골라져 있다", () => {
  open(ERROR_REPORT_STATE);
  expect(chosen("오류")).toBe("true");
});

test("그냥 열면 기능 요청이고, 열린 채로 오류 신고를 누르면 쓰던 글을 둔 채 오류로 바꾼다", () => {
  open();
  expect(chosen("기능 요청")).toBe("true");
  fireEvent.change(screen.getByRole("textbox", { name: "내용" }), { target: { value: "쓰던 글" } });

  fireEvent.click(screen.getByRole("button", { name: "오류 신고" }));

  expect(chosen("오류")).toBe("true");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "내용" }).value).toBe("쓰던 글");
});

test("새 요청은 종목·매매 상담에 답하지 않는다고 미리 알린다", () => {
  open();
  expect(screen.getByText(/종목·매매 상담에는 답하지 않습니다/)).toBeTruthy();
});

test("다른 종류로 바꾼 뒤 다시 누르면 오류로 돌아온다", () => {
  open(ERROR_REPORT_STATE);
  fireEvent.click(screen.getByRole("radio", { name: "기타" }));
  fireEvent.click(screen.getByRole("button", { name: "오류 신고" }));
  expect(chosen("오류")).toBe("true");
});
