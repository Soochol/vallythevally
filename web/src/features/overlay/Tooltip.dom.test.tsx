// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TooltipHost } from "./Tooltip";

const SHOW_DELAY_MS = 400;

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function advanceTooltipDelay() {
  act(() => {
    vi.advanceTimersByTime(SHOW_DELAY_MS);
  });
}

test("hovering A then focusing B keeps A title suppressed and leaving A keeps B focus tooltip open", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="첫 번째 동작">A</button>
      <button type="button" title="두 번째 동작">B</button>
    </>,
  );

  const btnA = screen.getByRole("button", { name: "A" });
  const btnB = screen.getByRole("button", { name: "B" });

  fireEvent.pointerOver(btnA);
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusIn(btnB);
  advanceTooltipDelay();
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("두 번째 동작");

  fireEvent.pointerOut(btnA, { relatedTarget: document.body });
  expect(btnA.getAttribute("title")).toBe("첫 번째 동작");
  expect(screen.getByRole("tooltip").textContent).toBe("두 번째 동작");
});

test("focusing A then hovering and leaving B keeps A focus tooltip open throughout", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="첫 번째 동작">A</button>
      <button type="button" title="두 번째 동작">B</button>
    </>,
  );

  const btnA = screen.getByRole("button", { name: "A" });
  const btnB = screen.getByRole("button", { name: "B" });

  fireEvent.focusIn(btnA);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("첫 번째 동작");

  fireEvent.pointerOver(btnB);
  expect(btnB.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("첫 번째 동작");

  fireEvent.pointerOut(btnB, { relatedTarget: document.body });
  expect(btnB.getAttribute("title")).toBe("두 번째 동작");
  expect(screen.getByRole("tooltip").textContent).toBe("첫 번째 동작");
});

test("hovering inner titled child then focusing outer titled parent opens parent tooltip with live title text", async () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="바깥 설명">
        <span>바깥</span>
        <span data-testid="inner" title="안쪽 설명">안쪽</span>
      </button>
    </>,
  );

  const outer = screen.getByRole("button");
  const inner = screen.getByTestId("inner");

  fireEvent.pointerOver(inner);
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.hasAttribute("title")).toBe(false);

  fireEvent.focusIn(outer);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("바깥 설명");

  act(() => {
    outer.setAttribute("title", "바뀐 바깥 설명");
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(outer.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("바뀐 바깥 설명");

  fireEvent.pointerOut(inner, { relatedTarget: document.body });
  expect(inner.getAttribute("title")).toBe("안쪽 설명");
  expect(outer.getAttribute("title")).toBe("바뀐 바깥 설명");
});

test("hovering A then focusing A without leaving opens focus tooltip while keeping A title suppressed", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="저장하기">저장</button>
    </>,
  );

  const btnA = screen.getByRole("button", { name: "저장" });

  fireEvent.pointerOver(btnA);
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusIn(btnA);
  advanceTooltipDelay();
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("저장하기");
});

test("mouse click focus on input does not open tooltip while subsequent keyboard focus does", () => {
  render(
    <>
      <TooltipHost />
      <input type="text" aria-label="종목" title="종목 코드 입력" />
    </>,
  );

  const input = screen.getByRole("textbox", { name: "종목" });

  fireEvent.pointerDown(input);
  fireEvent.focusIn(input);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusOut(input);
  fireEvent.keyDown(document.body, { key: "Tab" });
  fireEvent.focusIn(input);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("종목 코드 입력");
});

test("touch tap focus after pointerup and compatibility mousedown does not open tooltip while keyboard focus does", () => {
  render(
    <>
      <TooltipHost />
      <input type="text" aria-label="종목" title="종목 코드 입력" />
    </>,
  );

  const input = screen.getByRole("textbox", { name: "종목" });

  fireEvent.pointerDown(input);
  fireEvent.pointerUp(input);
  fireEvent.mouseDown(input);
  fireEvent.focusIn(input);
  fireEvent.mouseUp(input);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusOut(input);
  fireEvent.keyDown(document.body, { key: "Tab" });
  fireEvent.focusIn(input);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("종목 코드 입력");
});

test("data-own-tooltip suppresses title on hover and restores on leave without opening TooltipHost on focus", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-own-tooltip="" title="자체 툴팁">날짜</button>
    </>,
  );

  const btn = screen.getByRole("button", { name: "날짜" });

  fireEvent.pointerOver(btn);
  expect(btn.hasAttribute("title")).toBe(false);

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  expect(btn.getAttribute("title")).toBe("자체 툴팁");

  fireEvent.focusIn(btn);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("pointer click inside stopPropagation ancestor does not open tooltip", () => {
  render(
    <>
      <TooltipHost />
      <div onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" title="전 거래일">이전</button>
      </div>
    </>,
  );

  const btn = screen.getByRole("button", { name: "이전" });

  fireEvent.pointerDown(btn);
  fireEvent.focusIn(btn);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerUp(btn);
  fireEvent.focusOut(btn);
  fireEvent.keyDown(document.body, { key: "Tab" });
  fireEvent.focusIn(btn);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("전 거래일");
});

test("removing title from hovered inner child falls back to outer titled ancestor on focus", () => {
  render(
    <>
      <TooltipHost />
      <div data-testid="outer" title="바깥 설명">
        <button type="button" title="안쪽 설명">안쪽</button>
      </div>
    </>,
  );

  const outer = screen.getByTestId("outer");
  const inner = screen.getByRole("button", { name: "안쪽" });

  fireEvent.pointerOver(inner);
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.hasAttribute("title")).toBe(false);

  act(() => {
    inner.removeAttribute("title");
  });

  fireEvent.focusIn(inner);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("바깥 설명");

  fireEvent.pointerOut(inner, { relatedTarget: document.body });
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.getAttribute("title")).toBe("바깥 설명");
});

async function expectSuppressionReleased(el: HTMLElement, restoredTitle: string, nextTitle: string) {
  expect(el.getAttribute("title")).toBe(restoredTitle);
  expect(el.hasAttribute("aria-description")).toBe(false);
  act(() => {
    el.setAttribute("title", nextTitle);
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(el.getAttribute("title")).toBe(nextTitle);
  expect(el.hasAttribute("aria-description")).toBe(false);
}

test("unmounting hovered titled element then moving pointer to untitled element releases suppression", async () => {
  const { rerender } = render(
    <>
      <TooltipHost />
      <button type="button" title="저장하기">저장</button>
      <div data-testid="plain">빈 영역</div>
    </>,
  );

  const btn = screen.getByRole("button", { name: "저장" });
  const plain = screen.getByTestId("plain");

  fireEvent.pointerOver(btn);
  expect(btn.hasAttribute("title")).toBe(false);
  expect(btn.getAttribute("aria-description")).toBe("저장하기");

  rerender(
    <>
      <TooltipHost />
      {null}
      <div data-testid="plain">빈 영역</div>
    </>,
  );

  expect(btn.isConnected).toBe(false);
  expect(plain.isConnected).toBe(true);
  fireEvent.pointerOver(plain);
  await expectSuppressionReleased(btn, "저장하기", "이후 설명");
});

test("moving pointer to untitled element without pointerout releases prior suppression", async () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="첫 번째 동작">A</button>
      <div data-testid="plain">빈 영역</div>
    </>,
  );

  const btn = screen.getByRole("button", { name: "A" });
  const plain = screen.getByTestId("plain");

  fireEvent.pointerOver(btn);
  expect(btn.hasAttribute("title")).toBe(false);
  expect(btn.getAttribute("aria-description")).toBe("첫 번째 동작");

  fireEvent.pointerOver(plain);
  await expectSuppressionReleased(btn, "첫 번째 동작", "바뀐 동작");
});

test("moving pointer into inner empty-title child keeps outer suppression active while outside empty-title releases it", () => {
  render(
    <>
      <TooltipHost />
      <div data-testid="outer" title="바깥 설명">
        <span data-testid="empty-child" title="">안쪽</span>
      </div>
      <span data-testid="outside-empty" title="">바깥 빈 제목</span>
    </>,
  );

  const outer = screen.getByTestId("outer");
  const emptyChild = screen.getByTestId("empty-child");
  const outsideEmpty = screen.getByTestId("outside-empty");

  fireEvent.pointerOver(outer);
  expect(outer.hasAttribute("title")).toBe(false);
  expect(outer.getAttribute("aria-description")).toBe("바깥 설명");

  fireEvent.pointerOver(emptyChild);
  expect(outer.hasAttribute("title")).toBe(false);
  expect(outer.getAttribute("aria-description")).toBe("바깥 설명");

  fireEvent.pointerOver(outsideEmpty);
  expect(outer.getAttribute("title")).toBe("바깥 설명");
  expect(outer.hasAttribute("aria-description")).toBe(false);
});

test("unmounting hovered inner titled child then moving pointer onto titled ancestor re-suppresses ancestor", async () => {
  const { rerender } = render(
    <>
      <TooltipHost />
      <div data-testid="outer" title="바깥 설명">
        <button type="button" title="안쪽 설명">안쪽</button>
      </div>
    </>,
  );

  const outer = screen.getByTestId("outer");
  const inner = screen.getByRole("button", { name: "안쪽" });

  fireEvent.pointerOver(inner);
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.hasAttribute("title")).toBe(false);

  rerender(
    <>
      <TooltipHost />
      <div data-testid="outer" title="바깥 설명" />
    </>,
  );

  fireEvent.pointerOver(outer);
  expect(outer.hasAttribute("title")).toBe(false);
  expect(outer.getAttribute("aria-description")).toBe("바깥 설명");
  await expectSuppressionReleased(inner, "안쪽 설명", "이후 안쪽 설명");

  fireEvent.pointerOut(outer, { relatedTarget: document.body });
  expect(outer.getAttribute("title")).toBe("바깥 설명");
  expect(outer.hasAttribute("aria-description")).toBe(false);
});

test("data-hover-tooltip reveals tooltip after 400ms, ignores child transitions, and hides on leave", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-hover-tooltip="" title="8,404,800원">
        <span data-testid="label">수량</span>
        <b data-testid="value">120주</b>
      </button>
    </>,
  );

  const btn = screen.getByRole("button");
  const label = screen.getByTestId("label");
  const value = screen.getByTestId("value");

  fireEvent.pointerOver(label);
  expect(btn.hasAttribute("title")).toBe(false);
  act(() => {
    vi.advanceTimersByTime(SHOW_DELAY_MS - 1);
  });
  expect(screen.queryByRole("tooltip")).toBeNull();

  act(() => {
    btn.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: value }));
    value.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  });
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.getByRole("tooltip").textContent).toBe("8,404,800원");

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(btn.getAttribute("title")).toBe("8,404,800원");
});

test("data-hover-tooltip hides on pointerdown and cancels pending timer", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-hover-tooltip="" title="8,404,800원">120주</button>
    </>,
  );

  const btn = screen.getByRole("button");

  fireEvent.pointerOver(btn);
  fireEvent.pointerDown(btn);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  fireEvent.pointerOver(btn);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("8,404,800원");

  fireEvent.pointerDown(btn);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("data-hover-tooltip updates and clears live when title changes while hovered", async () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-hover-tooltip="" title="8,404,800원">120주</button>
    </>,
  );

  const btn = screen.getByRole("button");

  fireEvent.pointerOver(btn);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("8,404,800원");

  act(() => {
    btn.setAttribute("title", "9,100,000원");
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByRole("tooltip").textContent).toBe("9,100,000원");

  act(() => {
    btn.removeAttribute("title");
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("data-hover-tooltip works on disabled button and ignores touch pointerover", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" disabled data-hover-tooltip="" title="8,404,800원">
        <b data-testid="disabled-value">120주</b>
      </button>
    </>,
  );

  const btn = screen.getByRole("button");
  const value = screen.getByTestId("disabled-value");

  act(() => {
    value.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
  });
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  act(() => {
    value.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  });
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("8,404,800원");

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(btn.getAttribute("title")).toBe("8,404,800원");
});

test("normal titled element never opens hover tooltip and moving from hover-tooltip to normal element hides it", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-hover-tooltip="" title="8,404,800원">수량</button>
      <button type="button" title="설정">설정</button>
    </>,
  );

  const qty = screen.getByRole("button", { name: "수량" });
  const settings = screen.getByRole("button", { name: "설정" });

  fireEvent.pointerOver(settings);
  advanceTooltipDelay();
  expect(settings.hasAttribute("title")).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerOver(qty);
  expect(settings.getAttribute("title")).toBe("설정");
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("8,404,800원");

  fireEvent.pointerOver(settings);
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(qty.getAttribute("title")).toBe("8,404,800원");
  expect(settings.hasAttribute("title")).toBe(false);
});

test("removing data-hover-tooltip while updating title hides open tooltip and cancels pending hover reveal", async () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-hover-tooltip="" title="950,000원">5주</button>
    </>,
  );

  const btn = screen.getByRole("button");
  fireEvent.pointerOver(btn);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("950,000원");

  act(() => {
    btn.removeAttribute("data-hover-tooltip");
    btn.setAttribute("title", "체결 이력을 받는 중");
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  act(() => {
    btn.setAttribute("data-hover-tooltip", "");
    btn.setAttribute("title", "950,000원");
  });
  fireEvent.pointerOver(btn);
  act(() => {
    btn.removeAttribute("data-hover-tooltip");
  });
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("unmounting an active hover-tooltip target or its ancestor closes the open tooltip immediately", async () => {
  const { rerender } = render(
    <>
      <TooltipHost />
      <section>
        <div>
          <button type="button" data-hover-tooltip="" title="950,000원">5주</button>
        </div>
      </section>
    </>,
  );

  const btn = screen.getByRole("button");
  fireEvent.pointerOver(btn);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("950,000원");

  rerender(
    <>
      <TooltipHost />
      <section />
    </>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("data-hover-tooltip=icon names an icon button even when its hidden text equals the title", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-hover-tooltip="icon" title="소식"><span className="sr-only">소식</span></button>
    </>,
  );

  fireEvent.pointerOver(screen.getByRole("button", { name: "소식" }));
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(screen.getByRole("tooltip").textContent).toBe("소식");
});

function renderIconGroup() {
  render(
    <>
      <TooltipHost />
      <span data-icon-tooltips="">
        <button type="button" aria-label="차트 항상 위" title="항상 위"><svg /></button>
        <button type="button" aria-label="차트 크게 보기" title="크게 보기"><svg /></button>
        <button type="button" aria-label="날짜" aria-expanded="true" title="날짜 선택"><svg /></button>
        <button type="button" title="일봉으로 바꾸기">일</button>
        <span popover="manual"><button type="button" aria-label="판 닫기" title="닫기"><svg /></button></span>
      </span>
    </>,
  );
}

test("data-icon-tooltips 안에서는 아이콘만 있는 단추에만 이름이 나온다", () => {
  renderIconGroup();
  const button = (name: string) => screen.getByLabelText(name);
  const hover = (el: HTMLElement) => {
    fireEvent.pointerOver(el);
    advanceTooltipDelay();
    const text = screen.queryByRole("tooltip")?.textContent ?? null;
    fireEvent.pointerOut(el, { relatedTarget: document.body });
    return text;
  };

  expect(hover(button("차트 항상 위"))).toBe("항상 위");
  expect(hover(screen.getByText("일"))).toBeNull();
  expect(hover(button("날짜"))).toBeNull();
  expect(hover(button("판 닫기"))).toBeNull();
});

test("이름이 떠 있을 때 옆 아이콘으로 옮기면 기다리지 않고 바로 바뀐다", () => {
  renderIconGroup();
  const pin = screen.getByLabelText("차트 항상 위");
  const enlarge = screen.getByLabelText("차트 크게 보기");

  fireEvent.pointerOver(pin);
  expect(screen.queryByRole("tooltip")).toBeNull();
  advanceTooltipDelay();
  fireEvent.pointerOut(pin, { relatedTarget: enlarge });
  fireEvent.pointerOver(enlarge);
  expect(screen.getByRole("tooltip").textContent).toBe("크게 보기");

  fireEvent.pointerOut(enlarge, { relatedTarget: document.body });
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  fireEvent.pointerOver(pin);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("마우스로 눌러 연 판이 첫 단추에 초점을 옮겨도 툴팁은 뜨지 않는다", () => {
  render(
    <>
      <TooltipHost />
      <button type="button">열기</button>
      <button type="button" title="숨기기" aria-label="지표 숨기기" />
    </>,
  );
  const opener = screen.getByRole("button", { name: "열기" });
  fireEvent.pointerDown(opener);
  fireEvent.pointerUp(opener);
  fireEvent.click(opener);
  fireEvent.focusIn(screen.getByRole("button", { name: "지표 숨기기" }));
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();
});
