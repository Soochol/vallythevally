// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { LiveControl } from "./LiveControl";
import type { LivePhase } from "./useScreenerLive";

resetDomAfterEach();

const token = "0000000000000001.000000000000000a";

test.each<{ phase: LivePhase; name: string; spins: boolean }>([
  { phase: { kind: "idle" }, name: "실행", spins: false },
  { phase: { kind: "polling", token: null, cadence: null, lastCheckedAt: null, nextCheckAt: null, failures: 0 }, name: "중지", spins: true },
  { phase: { kind: "waiting", token, cadence: "snapshot", lastCheckedAt: 0, nextCheckAt: 30_000 }, name: "중지", spins: false },
  { phase: { kind: "closed", token, lastCheckedAt: 0, resumeAt: 30_000 }, name: "중지", spins: false },
])("$phase.kind 상태의 단추는 $name이고 조회하는 동안에만 돈다", ({ phase, name, spins }) => {
  render(<LiveControl phase={phase} disabled={false} title={undefined} onToggle={() => {}} />);
  const button = screen.getByRole("button", { name });
  expect(button.querySelector(".animate-spin") !== null).toBe(spins);
  expect(button.querySelector("svg")).not.toBeNull();
});
