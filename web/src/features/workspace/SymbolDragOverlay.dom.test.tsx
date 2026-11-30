// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { readDraggedSymbol, useSymbolDragStore, type SymbolDragPayload } from "../../stores/symbolDrag";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { SymbolDragOverlay } from "./SymbolDragOverlay";

beforeEach(() => {
  installDomShims();
  useSymbolDragStore.getState().end();
});

resetDomAfterEach();

test("SymbolDragOverlay는 타깃 drop 핸들러가 Zustand payload를 읽은 뒤에 버블 단계에서 드래그 상태를 비운다", () => {
  const dragged: SymbolDragPayload = { code: "005930", name: "삼성전자", sourceWindow: windowId("watchlist") };
  let received: SymbolDragPayload | null = null;
  const view = render(
    <>
      <SymbolDragOverlay />
      <div data-testid="drop-target" />
    </>,
  );
  const target = view.getByTestId("drop-target");
  target.addEventListener("drop", (event) => {
    received = readDraggedSymbol((event as DragEvent).dataTransfer ?? null);
  });

  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });
  act(() => {
    target.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  });

  expect(received).toEqual(dragged);
  expect(useSymbolDragStore.getState().payload).toBeNull();
});

test("SymbolDragOverlay는 드롭 대상 밖에서 drop 이벤트가 발생해도 버블 단계에서 드래그 상태를 비운다", () => {
  const dragged: SymbolDragPayload = { code: "000660", name: "SK하이닉스", sourceWindow: windowId("watchlist") };
  const view = render(
    <>
      <SymbolDragOverlay />
      <div data-testid="outside" />
    </>,
  );
  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });
  act(() => {
    view.getByTestId("outside").dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  });
  expect(useSymbolDragStore.getState().payload).toBeNull();
});
