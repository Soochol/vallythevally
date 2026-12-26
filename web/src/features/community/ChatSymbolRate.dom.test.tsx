// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import type { ChatMessageItem } from "../../api/community";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { stubQuoteBook } from "../../test/stubQuoteBook";
import { ChatMessageGroup } from "./ChatMessageGroup";
import { useChatSymbolQuotes } from "./useChatSymbolQuotes";

resetDomAfterEach();

const MESSAGE: ChatMessageItem = {
  id: 1,
  accountId: "user-2",
  authorName: "민수",
  authorIsOperator: false,
  isMine: false,
  body: "$000660 어떤가요",
  hidden: false,
  createdAtMs: 1_710_000_000_000,
  voteCount: 0,
  voted: false,
  replyTo: null,
  mentions: [],
  callsMe: false,
};

function Chat() {
  const symbolQuotes = useChatSymbolQuotes([MESSAGE]);
  const noop = () => {};
  return (
    <ChatMessageGroup
      group={{ kind: "group", id: "g", isMine: false, accountId: "user-2", authorName: "민수", authorIsOperator: false, authorLevel: null, activeSanction: null, messages: [MESSAGE] }}
      signedIn
      isOperator={false}
      activeToolsMsgId={null}
      overlayMsgId={null}
      symbolQuotes={symbolQuotes}
      onToggleTools={noop}
      onVote={noop}
      onReply={noop}
      onOpenProfile={noop}
      onOpenMenu={noop}
      onOpenMention={noop}
    />
  );
}

test("채팅의 종목 등락률은 예상체결가에 *를 붙이고 같은 등락률의 첫 체결에 떼어낸다", async () => {
  const book = stubQuoteBook();
  book.set("000660", "expected", 2.38);
  stubFetch(({ pathname }) => {
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/symbols/000660") return { body: { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true } };
    return undefined;
  });
  renderWithProviders(<Chat />);
  const chip = () => screen.getByRole("button", { name: /SK하이닉스/ }).textContent;
  await waitFor(() => expect(chip()).toBe("SK하이닉스+2.38%* 예상체결"));
  act(() => book.set("000660", "realtime", 2.38));
  expect(chip()).toBe("SK하이닉스+2.38%");
});
