// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ChatMessageItem } from "../../api/community";
import { useServerClock } from "../../api/serverClock";
import { useServerModeStore } from "../../api/serverMode";
import { useSessionCapabilitiesStore, useSessionProfileStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { resetDomAfterEach } from "../../test/domSetup";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { ChatTab } from "./ChatTab";

resetDomAfterEach();

const initialServerMode = useServerModeStore.getState();

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState(initialServerMode);
  useAccountStore.setState({ status: null });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
  useSessionProfileStore.setState({ nickname: null, chosenNickname: null, email: null });
});

const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`);

function chatMessage(id: number, clock: string, body: string, isMine: boolean): ChatMessageItem {
  return {
    id,
    accountId: isMine ? "acct-me" : "acct-other",
    authorName: isMine ? "내계정" : "다른사람",
    authorIsOperator: false,
    isMine,
    body,
    hidden: false,
    createdAtMs: at(clock),
    voteCount: 0,
    voted: false,
    replyTo: null,
    mentions: [],
    callsMe: false,
  };
}

const RECENT_OWN = chatMessage(2, "10:28:30", "방금 쓴 내 메시지", true);
const OLD_OWN = chatMessage(1, "10:19:00", "오래전에 쓴 내 메시지", true);
const OTHERS = chatMessage(3, "10:28:40", "다른 사람의 메시지", false);

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

async function advanceTo(clock: string) {
  await advance(at(clock) - Date.now());
}

async function openChat(messages: readonly ChatMessageItem[], { operator = false } = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(at("10:29:00"));
  useServerClock.setState({ serverTimeOrigin: at("10:29:00") - performance.now() });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "acct-me",
      signedInAt: at("09:00:00") / 1000,
      sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
  if (operator) {
    useServerModeStore.setState({ kind: "public" });
    useSessionCapabilitiesStore.setState({ roles: ["operator"], accountId: "acct-me" });
  }
  stubFetch((call) => {
    if (call.pathname === "/v1/community/chat") return { body: { messages, onlineCount: 2 } };
    if (call.pathname === "/v1/community/mutes") return { body: { mutes: [] } };
    return undefined;
  });
  const onCommit = vi.fn();
  renderWithProviders(
    <Profiler id="chat" onRender={onCommit}>
      <ChatTab />
    </Profiler>,
  );
  await advance(100);
  return { onCommit };
}

function messageRow(message: ChatMessageItem) {
  const row = screen.getByText(message.body).closest<HTMLElement>(".ch-m");
  if (row === null) throw new Error(message.body);
  return within(row);
}

const moreButton = (message: ChatMessageItem) => messageRow(message).queryByRole("button", { name: "더 보기" });
const messageMenu = () => screen.queryByRole("menu", { name: "메시지 동작" });

async function openMenu(message: ChatMessageItem) {
  fireEvent.click(messageRow(message).getByRole("button", { name: "더 보기" }));
  await advance(0);
}

test("내 메시지의 더 보기는 2분이 지나면 새 메시지 없이 사라지고 남의 메시지에는 남는다", async () => {
  await openChat([RECENT_OWN, OTHERS]);
  expect(moreButton(RECENT_OWN)).not.toBeNull();
  expect(moreButton(OTHERS)).not.toBeNull();

  await advanceTo("10:30:29");
  expect(moreButton(RECENT_OWN)).not.toBeNull();
  expect(moreButton(OTHERS)).not.toBeNull();

  await advanceTo("10:30:32");
  expect(moreButton(RECENT_OWN)).toBeNull();
  expect(moreButton(OTHERS)).not.toBeNull();
});

test("내 메시지 메뉴를 연 채로 삭제 기한이 지나면 메뉴가 닫힌다", async () => {
  await openChat([RECENT_OWN, OTHERS]);
  await openMenu(RECENT_OWN);
  expect(screen.getByRole("menuitem", { name: "삭제" })).toBeDefined();

  await advanceTo("10:30:32");
  expect(messageMenu()).toBeNull();
});

test("운영자의 오래된 내 메시지는 삭제 기한이 지나도 더 보기와 삭제가 남는다", async () => {
  await openChat([OLD_OWN, RECENT_OWN], { operator: true });
  expect(moreButton(OLD_OWN)).not.toBeNull();
  await openMenu(RECENT_OWN);

  await advanceTo("10:30:32");
  expect(moreButton(OLD_OWN)).not.toBeNull();
  expect(moreButton(RECENT_OWN)).not.toBeNull();
  expect(screen.getByRole("menuitem", { name: "삭제" })).toBeDefined();
});

test("2분 안에 쓴 내 메시지가 없으면 60초 동안 채팅을 다시 그리지 않는다", async () => {
  const { onCommit } = await openChat([OLD_OWN, OTHERS]);
  onCommit.mockClear();

  await advance(60_000);
  expect(onCommit).toHaveBeenCalledTimes(0);
});

test("내 메시지의 삭제 기한이 지나는 순간에는 채팅을 다시 그린다", async () => {
  const { onCommit } = await openChat([RECENT_OWN, OTHERS]);
  onCommit.mockClear();

  await advanceTo("10:30:32");
  expect(onCommit).toHaveBeenCalled();
});

test("보내기 전에 시작한 새로 읽기가 늦게 끝나도 보낸 말이 남는다", async () => {
  const sent = chatMessage(4, "10:29:00", "방금 보낸 말", true);
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "acct-me",
      signedInAt: at("09:00:00") / 1000,
      sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
  useSessionProfileStore.setState({ nickname: null, chosenNickname: "내계정", email: null });
  let answerStale = () => {};
  let reads = 0;
  let stored: readonly ChatMessageItem[] = [OTHERS];
  stubFetch((call) => {
    if (call.pathname === "/v1/community/mutes") return { body: { mutes: [] } };
    if (call.pathname !== "/v1/community/chat") return undefined;
    if (call.method === "POST") {
      stored = [OTHERS, sent];
      return { status: 201, body: { message: sent, eventId: 1 } };
    }
    reads += 1;
    const snapshot = { body: { messages: stored, onlineCount: 2 } };
    if (reads !== 2) return snapshot;
    return new Promise((resolve) => {
      answerStale = () => resolve(snapshot);
    });
  });
  const { client } = renderWithProviders(<ChatTab />);
  await screen.findByText(OTHERS.body);
  void client.invalidateQueries({ queryKey: ["community"] });
  await waitFor(() => expect(reads).toBe(2));

  const input = screen.getByRole("combobox", { name: "채팅 메시지" });
  fireEvent.change(input, { target: { value: sent.body } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByText(sent.body);
  await act(async () => answerStale());
  await waitFor(() => expect(client.isFetching()).toBe(0));

  expect(screen.getByText(sent.body)).toBeTruthy();
});
