// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PageStage } from "./PageStage";

vi.mock("../market-page/MarketPage", () => new Promise(() => {}));

installDomShims();
resetDomAfterEach();

describe("PageStage Suspense fallback", () => {
  it("전달된 fallback(Skeleton)을 본문 청크가 로드될 때까지 유지한다", () => {
    render(
      <MemoryRouter initialEntries={["/market"]}>
        <PageStage page="market" fallback={<div data-testid="stage-skeleton" />} />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("stage-skeleton")).toBeTruthy();
  });
});
