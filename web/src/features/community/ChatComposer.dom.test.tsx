// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { expect, test } from "vitest";
import { useSessionProfileStore } from "../../session/session";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ChatComposer } from "./ChatComposer";

resetDomAfterEach();

const SPEAKERS = [
  { accountId: "newest", name: "가나다", isOperator: false, level: 1 },
  { accountId: "older", name: "과장", isOperator: false, level: 1 },
];

function mountComposer(): HTMLTextAreaElement {
  useSessionProfileStore.setState({ chosenNickname: "나", nickname: null, email: null });
  renderWithProviders(
    <ChatComposer
      surface="desktop"
      signedIn
      replyTarget={null}
      speakers={SPEAKERS}
      inputRef={createRef<HTMLTextAreaElement>()}
      onCancelReply={() => {}}
      onSent={() => {}}
    />,
  );
  const input = screen.getByRole<HTMLTextAreaElement>("combobox");
  act(() => input.focus());
  return input;
}

const type = (input: HTMLTextAreaElement, value: string) =>
  fireEvent.change(input, { target: { value, selectionStart: value.length, selectionEnd: value.length } });

const optionCount = () => screen.queryAllByRole("option").length;

test.each([
  { name: "가나다", typed: ["@", "@ㄱ", "@가", "@간", "@가나", "@가낟", "@가나다"] },
  { name: "과장", typed: ["@", "@ㄱ", "@고", "@과", "@괒", "@과자", "@과장"] },
])("두벌식으로 $name 을 치는 동안 @ 목록이 닫히지 않는다", ({ name, typed }) => {
  const input = mountComposer();
  for (const value of typed) {
    type(input, value);
    expect(screen.queryAllByRole("option").some((option) => option.textContent?.includes(name)), value).toBe(true);
  }
  expect(optionCount()).toBe(1);
});

test("Esc로 목록을 닫고 보낸 뒤 다음 말에서 @를 치면 목록이 다시 열린다", async () => {
  stubFetch(() => new Response(JSON.stringify({ message: {}, eventId: 1 }), { status: 201, headers: { "content-type": "application/json" } }));
  const input = mountComposer();
  type(input, "@");
  fireEvent.keyDown(input, { key: "Escape" });
  type(input, "@hello");
  expect(optionCount()).toBe(0);
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(input.value).toBe(""));
  type(input, "@");
  expect(optionCount()).toBe(2);
});

test("앞에서 다른 사람을 골랐어도 새로 친 @는 가장 최근에 말한 사람부터 고른다", () => {
  const input = mountComposer();
  type(input, "@");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("@과장 ");
  type(input, "");
  type(input, "@");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("@가나다 ");
});

test("Enter는 보내고 Shift+Enter는 보내지 않고 줄을 바꾸며, 줄바꿈이 든 말을 그대로 보낸다", async () => {
  const bodies: unknown[] = [];
  stubFetch((call) => {
    bodies.push((call.json() as { body: string }).body);
    return new Response(JSON.stringify({ message: {}, eventId: 1 }), { status: 201, headers: { "content-type": "application/json" } });
  });
  const input = mountComposer();
  type(input, "첫 줄");
  expect(fireEvent.keyDown(input, { key: "Enter", shiftKey: true })).toBe(true);
  expect(bodies).toEqual([]);
  type(input, "첫 줄\n둘째 줄");
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  await waitFor(() => expect(input.value).toBe(""));
  expect(bodies).toEqual(["첫 줄\n둘째 줄"]);
});
