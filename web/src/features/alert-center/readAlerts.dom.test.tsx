// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { InboxNotificationItem, InboxResponse } from "../../api/community";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { createTestQueryClient } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useReadAlerts } from "./readAlerts";
import { useReceivedAlerts } from "./useReceivedAlerts";

resetDomAfterEach();

const reply = (id: string): InboxNotificationItem => ({ id, kind: "reply", title: "내 글", body: id, refId: "p1", readAtMs: null, createdAtMs: 1 });
const posted: unknown[] = [];

beforeEach(() => {
  posted.length = 0;
  localStorage.clear();
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useAccountStore.setState({ status: { state: "signed_in" } as never });
});

function serve(inbox: InboxResponse, readStatus = 204) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/inbox/read")) {
      posted.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: readStatus });
    }
    return Response.json(inbox);
  });
}

function mount() {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => ({ received: useReceivedAlerts(), read: useReadAlerts() }), { wrapper });
}

test("묶인 댓글 줄을 읽으면 댓글 셋의 번호가 모두 전송되고 목록에서 읽음이 된다", async () => {
  const inbox = { notifications: [reply("a"), reply("b"), reply("c")], broadcasts: [], importantBanner: null, unreadCount: 3 };
  serve(inbox);
  const { result } = mount();
  await waitFor(() => expect(result.current.received.items).toHaveLength(1));
  serve({ ...inbox, notifications: inbox.notifications.map((item) => ({ ...item, readAtMs: 2 })), unreadCount: 0 });
  act(() => result.current.read.readOne(result.current.received.items[0]!));
  await waitFor(() => expect(result.current.received.items[0]!.unseen).toBe(false));
  expect(posted).toEqual([{ ids: ["a", "b", "c"] }]);
});

test("모두 읽음은 서버에 전체 읽음을 보낸다", async () => {
  serve({ notifications: [reply("a")], broadcasts: [], importantBanner: null, unreadCount: 1 });
  const { result } = mount();
  await waitFor(() => expect(result.current.received.items).toHaveLength(1));
  act(() => result.current.read.readAll());
  await waitFor(() => expect(posted).toEqual([{ all: true }]));
});

test("서버가 읽음을 거절하면 안 본 줄로 되돌아온다", async () => {
  serve({ notifications: [reply("a")], broadcasts: [], importantBanner: null, unreadCount: 1 }, 500);
  const { result } = mount();
  await waitFor(() => expect(result.current.received.items).toHaveLength(1));
  act(() => result.current.read.readOne(result.current.received.items[0]!));
  await waitFor(() => expect(posted).toHaveLength(1));
  await waitFor(() => expect(result.current.received.items[0]!.unseen).toBe(true));
});

test("로그인하지 않으면 남은 서버 알림을 보이지 않는다", async () => {
  serve({ notifications: [reply("a")], broadcasts: [], importantBanner: null, unreadCount: 1 });
  const { result } = mount();
  await waitFor(() => expect(result.current.received.items).toHaveLength(1));
  act(() => useAccountStore.setState({ status: { state: "signed_out" } as never }));
  expect(result.current.received.items).toEqual([]);
});
