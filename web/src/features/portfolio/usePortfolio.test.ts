import { expect, test } from "vitest";
import { reloadWhenLinkOpens } from "./usePortfolio";

function fakeLink() {
  const listeners = new Set<(view: { readonly link: string }) => void>();
  let current = "connecting";
  return {
    watchLink: (listener: (view: { readonly link: string }) => void) => {
      listeners.add(listener);
      listener({ link: current });
      return () => listeners.delete(listener);
    },
    move: (link: string) => {
      current = link;
      for (const listener of [...listeners]) listener({ link });
    },
    watching: () => listeners.size,
  };
}

test("게이트웨이 링크가 열림으로 바뀌면 한 번 다시 읽고, 처음부터 열려 있거나 열린 채 반복되면 읽지 않는다", () => {
  const link = fakeLink();
  let reloads = 0;
  const stop = reloadWhenLinkOpens(link.watchLink, () => reloads++);
  expect(reloads).toBe(0);
  link.move("open");
  expect(reloads).toBe(1);
  link.move("open");
  expect(reloads).toBe(1);
  link.move("down");
  link.move("open");
  expect(reloads).toBe(2);
  stop();
  expect(link.watching()).toBe(0);

  const opened = fakeLink();
  opened.move("open");
  let initial = 0;
  reloadWhenLinkOpens(opened.watchLink, () => initial++);
  expect(initial).toBe(0);
});

test("게이트웨이가 없으면 아무것도 구독하지 않는다", () => {
  expect(reloadWhenLinkOpens(undefined, () => undefined)()).toBeUndefined();
});
