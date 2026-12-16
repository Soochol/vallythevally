// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { createRef } from "react";
import { expect, test } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { VaultFrame } from "./vaultFrame";

installDomShims();
resetDomAfterEach();

const heightOf = (heightPx: number | null): string => {
  const { container } = render(<VaultFrame frameRef={createRef()} src="https://vault.example/vault.html" heightPx={heightPx} />);
  return (container.querySelector("iframe") as HTMLIFrameElement).style.height;
};

test("금고 칸은 높이를 받기 전에는 최소 높이 토큰을 쓰고 받은 뒤에는 그 정수 px을 쓴다", () => {
  expect(heightOf(null)).toBe("var(--vault-frame-min-h)");
  expect(heightOf(321)).toBe("321px");
});
