import { describe, expect, it } from "vitest";
import { activeCallQuery, calledPeople, type ChatDraft, chatDraftReducer, draftToWire, EMPTY_DRAFT, matchesCallQuery, placeCall } from "./chatDraft";

const typed = (draft: ChatDraft, text: string, caret = text.length) => chatDraftReducer(draft, { type: "edit", text, caret });

const called = (draft: ChatDraft, accountId: string, name: string, from = draft.text.length, to = from) =>
  chatDraftReducer(draft, { type: "call", accountId, name, from, to });

const sliceOf = (draft: ChatDraft) => draft.mentions.map(({ accountId, start, length }) => [accountId, draft.text.slice(start, start + length)]);

describe("placeCall", () => {
  it("치던 @ 뒤 글자를 이름으로 바꾸고 커서를 이름 뒤 공백 다음에 둔다", () => {
    const draft = typed(EMPTY_DRAFT, "안녕 @sc");
    const placed = placeCall(draft, { accountId: "a", name: "schu", from: 3, to: 6 });
    expect(placed.draft.text).toBe("안녕 @schu ");
    expect(placed.caret).toBe("안녕 @schu ".length);
    expect(sliceOf(placed.draft)).toEqual([["a", "@schu"]]);
  });

  it("단추로 넣을 때는 앞 글자와 띄우고 뒤에 공백이 있으면 더하지 않는다", () => {
    expect(called(typed(EMPTY_DRAFT, "안녕"), "a", "schu").text).toBe("안녕 @schu ");
    const inMiddle = called(typed(EMPTY_DRAFT, "앞 뒤"), "a", "schu", 1);
    expect(inMiddle.text).toBe("앞 @schu 뒤");
    expect(sliceOf(inMiddle)).toEqual([["a", "@schu"]]);
  });

  it("앞서 부른 자리 앞에 끼워 넣으면 뒤 자리를 밀고 순서를 지킨다", () => {
    const first = called(EMPTY_DRAFT, "a", "schu");
    const second = called(first, "b", "별빛", 0);
    expect(sliceOf(second)).toEqual([["b", "@별빛"], ["a", "@schu"]]);
  });
});

describe("chatDraftReducer edit", () => {
  const two = called(called(EMPTY_DRAFT, "a", "schu"), "b", "별빛");

  it("앞에 글자를 넣고 지우면 자리가 따라 움직인다", () => {
    const pushed = typed(two, `야 ${two.text}`, 2);
    expect(sliceOf(pushed)).toEqual([["a", "@schu"], ["b", "@별빛"]]);
    const pulled = typed(pushed, two.text, 0);
    expect(sliceOf(pulled)).toEqual([["a", "@schu"], ["b", "@별빛"]]);
  });

  it("부른 이름 안을 지우거나 고치면 그 부르기만 사라지고 글자는 남는다", () => {
    const deleted = typed(two, "@shu @별빛 ", 2);
    expect(deleted.text).toBe("@shu @별빛 ");
    expect(sliceOf(deleted)).toEqual([["b", "@별빛"]]);
    const inserted = typed(two, "@scXhu @별빛 ", 4);
    expect(sliceOf(inserted)).toEqual([["b", "@별빛"]]);
  });

  it("같은 글자가 되풀이돼도 커서로 고친 자리를 가려 낸다", () => {
    const repeated = called(typed(EMPTY_DRAFT, "@"), "a", "schu", 1);
    expect(repeated.text).toBe("@ @schu ");
    const frontAt = typed(repeated, "@@ @schu ", 1);
    expect(sliceOf(frontAt)).toEqual([["a", "@schu"]]);
    const same = called(called(EMPTY_DRAFT, "a", "kim"), "b", "kim");
    expect(same.text).toBe("@kim @kim ");
    const firstRemoved = typed(same, "@kim ", 0);
    expect(sliceOf(firstRemoved)).toEqual([["b", "@kim"]]);
    const secondRemoved = typed(same, "@kim ", 5);
    expect(sliceOf(secondRemoved)).toEqual([["a", "@kim"]]);
  });

  it("부른 이름 바로 뒤에 이어 쓰면 부르기가 남는다", () => {
    const one = called(EMPTY_DRAFT, "a", "schu");
    expect(sliceOf(typed(one, "@schu님 ", 6))).toEqual([["a", "@schu"]]);
  });

  it("전체를 지우거나 비우면 부르기도 없다", () => {
    expect(typed(two, "", 0).mentions).toEqual([]);
    expect(chatDraftReducer(two, { type: "clear" })).toBe(EMPTY_DRAFT);
  });
});

describe("activeCallQuery", () => {
  const queryAt = (text: string, caret = text.length) => activeCallQuery(typed(EMPTY_DRAFT, text), caret)?.query ?? null;

  it("@ 뒤 커서까지의 글자를 찾는 말로 읽는다", () => {
    expect(queryAt("@")).toBe("");
    expect(queryAt("안녕 @sc")).toBe("sc");
    expect(queryAt("안녕@별")).toBe("별");
    expect(queryAt("@별빛 트레")).toBe("별빛 트레");
    expect(queryAt("@schu 뒤", 3)).toBe("sc");
  });

  it("메일 주소처럼 영문·숫자에 붙은 @는 부르기가 아니다", () => {
    expect(queryAt("abc@example")).toBeNull();
    expect(queryAt("user1@")).toBeNull();
  });

  it("@ 뒤가 공백이나 줄바꿈이거나 12자를 넘으면 닫는다", () => {
    expect(queryAt("@ 안녕")).toBeNull();
    expect(queryAt("@별\n빛")).toBeNull();
    expect(queryAt(`@${"가".repeat(12)}`)).toBe("가".repeat(12));
    expect(queryAt(`@${"가".repeat(13)}`)).toBeNull();
  });

  it("이미 넣은 부르기의 @에서는 열지 않는다", () => {
    const one = called(EMPTY_DRAFT, "a", "schu");
    expect(activeCallQuery(one, one.text.length)).toBeNull();
  });
});

describe("matchesCallQuery", () => {
  it("대소문자를 가리지 않고 한글은 조합 중인 글자까지 앞에서 맞춘다", () => {
    expect(matchesCallQuery("Schu", "sc")).toBe(true);
    expect(matchesCallQuery("schu", "hu")).toBe(false);
    expect(matchesCallQuery("별빛", "벼")).toBe(true);
    expect(matchesCallQuery("별빛", "별ㅂ")).toBe(true);
    expect(matchesCallQuery("별빛", "달")).toBe(false);
    expect(matchesCallQuery("별빛", "")).toBe(true);
  });
});

describe("draftToWire", () => {
  it("앞뒤 공백을 자른 본문의 코드 포인트로 자리를 센다", () => {
    const draft = called(typed(EMPTY_DRAFT, "  🚀🚀 "), "a", "schu");
    expect(draft.text).toBe("  🚀🚀 @schu ");
    expect(draftToWire(draft)).toEqual({ body: "🚀🚀 @schu", mentions: [{ accountId: "a", start: 3, length: 5 }] });
  });

  it("이모지 이름의 길이도 코드 포인트로 센다", () => {
    const draft = called(EMPTY_DRAFT, "a", "🐜개미");
    expect(draftToWire(draft)).toEqual({ body: "@🐜개미", mentions: [{ accountId: "a", start: 0, length: 4 }] });
  });

  it("직접 친 @이름은 글자로만 보낸다", () => {
    expect(draftToWire(typed(EMPTY_DRAFT, "@schu 안녕"))).toEqual({ body: "@schu 안녕", mentions: [] });
  });

  it("부른 서로 다른 사람 수는 계정으로 센다", () => {
    const thrice = called(called(called(EMPTY_DRAFT, "a", "schu"), "a", "schu"), "b", "schu");
    expect(calledPeople(thrice)).toBe(2);
  });
});
