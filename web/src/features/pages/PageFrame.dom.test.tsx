// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PageFrame } from "./PageFrame";

resetDomAfterEach();

describe("PageFrame", () => {
  beforeEach(() => {
    installDomShims();
  });

  it("기본 titleDisplay에서는 page-frame-bar와 보이는 h1 제목을 그린다", () => {
    const { container } = render(
      <MemoryRouter>
        <PageFrame title="시장 종합">
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );

    expect(container.querySelector(".page-frame-bar")).not.toBeNull();
    const heading = screen.getByRole("heading", { level: 1, name: "시장 종합" });
    expect(heading.className).toBe("page-frame-title");
  });

  it("titleDisplay가 sr-only이고 actions·신선도가 없으면 page-frame-bar를 생략하고 sr-only h1 하나만 남긴다", () => {
    const { container } = render(
      <MemoryRouter>
        <PageFrame title="홈" titleDisplay="sr-only">
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );

    expect(container.querySelector(".page-frame-bar")).toBeNull();
    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent).toBe("홈");
    expect(headings[0]?.className).toBe("sr-only");
  });

  it("titleDisplay가 sr-only여도 actions가 있으면 page-frame-bar를 유지하고 h1만 sr-only로 둔다", () => {
    const { container } = render(
      <MemoryRouter>
        <PageFrame title="홈" titleDisplay="sr-only" actions={<button type="button">도구</button>}>
          <div>본문</div>
        </PageFrame>
      </MemoryRouter>,
    );

    expect(container.querySelector(".page-frame-bar")).not.toBeNull();
    const heading = screen.getByRole("heading", { level: 1, name: "홈" });
    expect(heading.className).toBe("sr-only");
    expect(screen.getByRole("button", { name: "도구" })).toBeTruthy();
  });
});
