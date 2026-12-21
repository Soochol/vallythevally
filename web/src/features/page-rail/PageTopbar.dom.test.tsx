// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ALL_PAGES, labelOfPage, pathOfPage, type NonWorkspacePageId } from "./pages";
import { PageTopbar } from "./PageTopbar";

const NON_WORKSPACE_PAGES: readonly NonWorkspacePageId[] = ALL_PAGES
  .map((page) => page.id)
  .filter((id): id is NonWorkspacePageId => id !== "workspace");

resetDomAfterEach();

describe("PageTopbar", () => {
  beforeEach(() => {
    installDomShims();
  });

  it.each(NON_WORKSPACE_PAGES)(
    "%s 페이지 위 막대는 페이지 이름만 보이고 가로 사이트 메뉴와 커뮤니티 단추를 두지 않는다",
    (page) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      try {
        const { container } = render(
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[pathOfPage(page)]}>
              <PageTopbar page={page} />
            </MemoryRouter>
          </QueryClientProvider>,
        );

        const title = container.querySelector(".page-topbar-title");
        expect(title?.textContent).toBe(labelOfPage(page));
        expect(container.querySelectorAll("nav")).toHaveLength(0);
        expect(screen.queryByRole("navigation")).toBeNull();
        expect(screen.getAllByRole("link")).toHaveLength(1);
        expect(screen.queryByRole("button", { name: "커뮤니티" })).toBeNull();
      } finally {
        client.clear();
      }
    },
  );
});
