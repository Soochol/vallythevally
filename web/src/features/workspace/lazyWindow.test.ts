import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { lazyWindow } from "./windowKindViews";

const Body = () => null;

test("미리 받기는 몇 번을 불러도 창 코드를 한 번만 받는다", async () => {
  const load = vi.fn(async () => ({ Body }));
  const content = lazyWindow(load, "Body");
  content.preload();
  content.preload();
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
});

test("받기에 실패하면 다음 미리 받기에서 다시 받는다", async () => {
  const load = vi.fn<() => Promise<{ Body: typeof Body }>>().mockRejectedValueOnce(new Error("네트워크")).mockResolvedValue({ Body });
  const content = lazyWindow(load, "Body");
  content.preload();
  await vi.waitFor(() => {
    content.preload();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

test("미리 받아 둔 창은 처음 그릴 때 바로 본문을 보인다", async () => {
  const load = vi.fn(async () => ({ Body: () => "본문" }));
  const content = lazyWindow(load, "Body");
  const draw = () => renderToString(createElement(content.Content, { id: windowId("c0") }));
  expect(draw()).toBe("");
  content.preload();
  await vi.waitFor(() => expect(draw()).toBe("본문"));
  expect(load).toHaveBeenCalledOnce();
});
