// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { Menu } from "../menu/Menu";
import { RadioMenu } from "../menu/RadioMenu";
import { PopGroup, PopItem, PopoverFrame, PopRow, PopSearchField, PopSwitchRow } from "./PopoverFrame";

resetDomAfterEach();

beforeEach(() => {
  HTMLElement.prototype.showPopover ??= function () {};
  HTMLElement.prototype.hidePopover ??= function () {};
});

const childClasses = (element: Element) => [...element.children].map((child) => child.className);

test("제목 머리는 제목, 오른쪽 보조 글, 닫기 단추 순서이고 본문 뒤에 아래 동작이 온다", () => {
  const onClose = vi.fn();
  const { container } = render(
    <PopoverFrame head={{ title: "체결 설정", aside: "바꾸면 바로 적용", onClose }} footer={<button type="button">기본값으로</button>}>
      <p>본문</p>
    </PopoverFrame>,
  );
  const frame = container.firstElementChild!;
  expect(childClasses(frame)).toEqual(["pop-frame-head", "pop-frame-body", "pop-frame-foot"]);
  const head = frame.querySelector(".pop-frame-head")!;
  expect(childClasses(head)).toEqual(["pop-frame-title", "pop-frame-aside", "pop-frame-close"]);
  expect(head.textContent).toBe("체결 설정바꾸면 바로 적용");
  expect(frame.querySelector(".pop-frame-body")?.textContent).toBe("본문");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("닫기 단추의 이름은 closeLabel로 바꾸고 주지 않으면 닫기다", () => {
  const { rerender } = render(<PopoverFrame head={{ title: "지표", onClose: () => {} }}>본문</PopoverFrame>);
  expect(screen.getByRole("button", { name: "닫기" })).toBeTruthy();
  rerender(<PopoverFrame head={{ title: "지표", onClose: () => {}, closeLabel: "설정 닫기" }}>본문</PopoverFrame>);
  expect(screen.getByRole("button", { name: "설정 닫기" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "닫기" })).toBeNull();
});

test("보조 글과 닫기와 아래 동작은 주었을 때만 생기고 search 머리는 제목 머리를 대신한다", () => {
  const { container, rerender } = render(<PopoverFrame head={{ title: "가격축" }}>본문</PopoverFrame>);
  expect(container.querySelector(".pop-frame-aside")).toBeNull();
  expect(container.querySelector(".pop-frame-close")).toBeNull();
  expect(container.querySelector(".pop-frame-foot")).toBeNull();

  rerender(<PopoverFrame head={{ search: <PopSearchField aria-label="종목 입력" placeholder="종목 이름이나 코드" /> }}>목록</PopoverFrame>);
  expect(childClasses(container.firstElementChild!)).toEqual(["pop-frame-search", "pop-frame-body"]);
  expect(container.querySelector(".pop-frame-head")).toBeNull();
  expect(screen.getByRole("textbox", { name: "종목 입력" }).getAttribute("placeholder")).toBe("종목 이름이나 코드");

  rerender(<PopoverFrame>본문만</PopoverFrame>);
  expect(childClasses(container.firstElementChild!)).toEqual(["pop-frame-body"]);
  expect(container.querySelector(".pop-frame-head")).toBeNull();
  expect(container.querySelector(".pop-frame-search")).toBeNull();

  rerender(<PopoverFrame footer={<span>아래</span>}>본문</PopoverFrame>);
  expect(childClasses(container.firstElementChild!)).toEqual(["pop-frame-body", "pop-frame-foot"]);
});

test("PopGroup은 이름표가 붙은 group이고 PopRow는 이름, 설명, 조작 순서다", () => {
  render(
    <PopGroup label="걸러 보기 · 모든 체결창">
      <PopRow label="최소 금액" description="이 값 아래는 숨김">
        <button type="button">전체</button>
      </PopRow>
    </PopGroup>,
  );
  const group = screen.getByRole("group", { name: "걸러 보기 · 모든 체결창" });
  const row = group.querySelector(".pop-row")!;
  expect(childClasses(row)).toEqual(["pop-row-text", "pop-row-control"]);
  expect(childClasses(row.querySelector(".pop-row-text")!)).toEqual(["pop-row-label", "pop-row-desc"]);
  expect(within(row.querySelector(".pop-row-control") as HTMLElement).getByRole("button", { name: "전체" })).toBeTruthy();
});

test("PopSwitchRow는 이름이 붙은 switch를 켜고 끄고, 이름표를 눌러도 같은 switch가 바뀐다", () => {
  function Host() {
    const [on, setOn] = useState(false);
    return <PopSwitchRow label="구분선" description="줄 사이에 선" checked={on} onChange={setOn} />;
  }
  render(<Host />);
  const toggle = screen.getByRole("switch", { name: "구분선" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.getAttribute("aria-describedby")).toBe(screen.getByText("줄 사이에 선").id);
  fireEvent.click(toggle);
  expect(screen.getByRole("switch", { name: "구분선" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByText("구분선"));
  expect(screen.getByRole("switch", { name: "구분선" }).getAttribute("aria-checked")).toBe("false");
});

test("PopSwitchRow의 ariaLabel은 보이는 글자와 다른 접근 가능한 이름을 정하고 끄면 누를 수 없다", () => {
  const onChange = vi.fn();
  render(<PopSwitchRow label="소리" ariaLabel="큰 체결 소리" checked={false} disabled onChange={onChange} beforeSwitch={<button type="button">미리 듣기</button>} />);
  const toggle = screen.getByRole("switch", { name: "큰 체결 소리" });
  expect((toggle as HTMLButtonElement).disabled).toBe(true);
  expect(toggle.previousElementSibling?.textContent).toBe("미리 듣기");
  fireEvent.click(toggle);
  expect(onChange).not.toHaveBeenCalled();
});

test("PopItem은 고른 줄에 역할에 맞는 속성과 data-selected를 두고 체크 표시를 그리지 않는다", () => {
  const { container, rerender } = render(<PopItem selected meta="005930 코스피">삼성전자</PopItem>);
  const radio = screen.getByRole("menuitemradio", { name: "삼성전자 005930 코스피" });
  expect(radio.getAttribute("aria-checked")).toBe("true");
  expect(radio.hasAttribute("data-selected")).toBe(true);
  expect(container.querySelector("svg")).toBeNull();
  expect(childClasses(radio)).toEqual(["pop-item-label", "pop-item-meta"]);

  rerender(<PopItem role="option" selected={false}>삼성전자</PopItem>);
  const option = screen.getByRole("option", { name: "삼성전자" });
  expect(option.getAttribute("aria-selected")).toBe("false");
  expect(option.hasAttribute("aria-checked")).toBe(false);
  expect(option.hasAttribute("data-selected")).toBe(false);

  rerender(<PopItem role="menuitem">삼성전자</PopItem>);
  const item = screen.getByRole("menuitem", { name: "삼성전자" });
  expect(item.hasAttribute("aria-checked")).toBe(false);
  expect(item.hasAttribute("aria-selected")).toBe(false);

  rerender(<PopItem role="menuitem" lead={<svg data-testid="lead-icon" />}>삼성전자</PopItem>);
  const withLead = screen.getByRole("menuitem", { name: "삼성전자" });
  const lead = withLead.querySelector(".pop-item-lead");
  expect(lead?.getAttribute("aria-hidden")).toBe("true");
  expect(lead?.querySelector("[data-testid=lead-icon]")).not.toBeNull();
});

function MenuHost({ framed }: { framed: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root}>
      <button type="button">열기</button>
      <RadioMenu
        label="가격축"
        root={root}
        className="axis-menu"
        options={[{ value: "a", label: "일반" }, { value: "b", label: "로그" }]}
        value="b"
        onChoose={() => {}}
        onClose={() => {}}
        frame={framed ? { title: "가격축", aside: "단축키 L" } : undefined}
      />
    </div>
  );
}

test("RadioMenu에 frame을 주면 같은 머리 아래에 항목이 놓이고 고른 항목은 체크 없이 aria-checked만 갖는다", () => {
  render(<MenuHost framed />);
  const menu = screen.getByRole("menu", { name: "가격축" });
  expect(menu.classList.contains("ui-menu-framed")).toBe(true);
  const frame = menu.querySelector(".pop-frame")!;
  expect(childClasses(frame)).toEqual(["pop-frame-head", "pop-frame-body"]);
  expect(frame.querySelector(".pop-frame-head")?.textContent).toBe("가격축단축키 L");
  const chosen = within(menu).getByRole("menuitemradio", { name: "로그" });
  expect(chosen.getAttribute("aria-checked")).toBe("true");
  expect(within(menu).getByRole("menuitemradio", { name: "일반" }).getAttribute("aria-checked")).toBe("false");
  expect(menu.querySelector("[data-menu-icon]")).toBeNull();
  expect(menu.querySelector("svg")).toBeNull();
});

test("frame이 없는 RadioMenu는 지금 모양 그대로 체크 표시 칸을 둔다", () => {
  render(<MenuHost framed={false} />);
  const menu = screen.getByRole("menu", { name: "가격축" });
  expect(menu.classList.contains("ui-menu-framed")).toBe(false);
  const frame = menu.querySelector(".pop-frame");
  expect(frame).not.toBeNull();
  expect(frame?.querySelector(".pop-frame-head")).toBeNull();
  expect(menu.querySelectorAll("[data-menu-icon]")).toHaveLength(2);
  expect(menu.querySelector("[aria-checked=true] svg")).not.toBeNull();
});

test("frame을 준 Menu의 action 항목은 아이콘이 있을 때만 아이콘 칸을 둔다", () => {
  function Host() {
    const root = useRef<HTMLDivElement>(null);
    return (
      <div ref={root}>
        <Menu
          label="오른쪽 메뉴"
          root={root}
          frame={{ title: "152,397원", aside: "2026-08-11" }}
          onClose={() => {}}
          items={[
            { kind: "action", label: "이 가격에 수평선", shortcut: "Alt+H", onSelect: () => {} },
            { kind: "action", label: "복사", icon: <svg data-testid="icon" />, onSelect: () => {} },
          ]}
        />
      </div>
    );
  }
  render(<Host />);
  const menu = screen.getByRole("menu", { name: "오른쪽 메뉴" });
  expect(menu.querySelectorAll("[data-menu-icon]")).toHaveLength(1);
  expect(within(menu).getByRole("menuitem", { name: /이 가격에 수평선/ }).querySelector("[data-menu-icon]")).toBeNull();
  expect(within(menu).getByTestId("icon")).toBeTruthy();
});

test("frame이 없는 글자 전용 action Menu는 빈 아이콘 칸을 두지 않고 아이콘이 섞이면 함께 둔다", () => {
  function Host({ withIcon }: { withIcon: boolean }) {
    const root = useRef<HTMLDivElement>(null);
    return (
      <div ref={root}>
        <Menu
          label="문맥 메뉴"
          root={root}
          onClose={() => {}}
          items={[
            { kind: "action", label: "복사", icon: withIcon ? <svg data-testid="ctx-icon" /> : undefined, onSelect: () => {} },
            { kind: "action", label: "삭제", onSelect: () => {} },
          ]}
        />
      </div>
    );
  }
  const { rerender } = render(<Host withIcon={false} />);
  expect(screen.getByRole("menu", { name: "문맥 메뉴" }).querySelector("[data-menu-icon]")).toBeNull();
  rerender(<Host withIcon />);
  expect(screen.getByRole("menu", { name: "문맥 메뉴" }).querySelectorAll("[data-menu-icon]")).toHaveLength(2);
});
