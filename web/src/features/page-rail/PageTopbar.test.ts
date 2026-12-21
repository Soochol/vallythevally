import { expect, test } from "vitest";
import { ALL_PAGES, isContentPage, labelOfPage, type ContentPageId } from "./pages";
import { pageTopbarStartFor } from "./PageTopbar";

const CONTENT_PAGES: readonly ContentPageId[] = ALL_PAGES.map((page) => page.id).filter(isContentPage);

test("home topbar renders the site navigation menu", () => {
  expect(pageTopbarStartFor("home")).toEqual({ kind: "home-nav" });
});

test("every content page topbar renders its page label instead of the site menu", () => {
  expect(CONTENT_PAGES.length).toBeGreaterThan(0);
  for (const page of CONTENT_PAGES) {
    expect(pageTopbarStartFor(page)).toEqual({
      kind: "page-title",
      label: labelOfPage(page),
    });
  }
});
