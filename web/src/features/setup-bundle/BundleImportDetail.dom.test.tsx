// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { BundleImportDetail } from "./BundleImportDetail";
import type { ImportPreview, ImportResult } from "./types";

const transfer = vi.hoisted(() => ({ inspect: vi.fn(), execute: vi.fn(), read: vi.fn() }));
vi.mock("./codec", () => ({ readBundleFile: transfer.read }));
vi.mock("./transfer", () => ({ defaultOverlapPolicies: () => ({}), inspectImport: transfer.inspect, executeImport: transfer.execute }));

const PREVIEW = {
  parsed: {},
  existing: {},
  kinds: [{ documentKind: "watchlists", label: "관심종목", incomingCount: 3, overlapCount: 1 }],
  desktopOnly: [],
  unimported: [],
  strippedJournalMarketFields: 0,
} as unknown as ImportPreview;

const RESULT = {
  outcomes: [{ documentKind: "watchlists", label: "관심종목", written: 2, skipped: 1, failed: 0 }],
  failures: [],
  desktopOnly: [],
  unimported: [],
  strippedJournalMarketFields: 0,
  verification: { version: 1, summary: {}, documents: [] },
} as unknown as ImportResult;

const FILE = new File(["{}"], "vally-setup.json");

beforeEach(() => {
  installDomShims();
  transfer.read.mockReset().mockResolvedValue({});
  transfer.inspect.mockReset().mockResolvedValue(PREVIEW);
  transfer.execute.mockReset().mockResolvedValue(RESULT);
  useSelectionStore.setState({ dialog: { kind: "system-settings", place: { at: "detail", detail: { kind: "bundle-import", file: FILE } } } });
});

resetDomAfterEach();

test("파일을 검사한 뒤 미리보기를 보이고 가져오기를 실행하면 결과를 보인다", async () => {
  renderWithProviders(<BundleImportDetail file={FILE} />);
  expect(screen.getByRole("status").textContent).toContain("vally-setup.json");
  const preview = await screen.findByTestId("setup-bundle-preview");
  expect(preview.textContent).toContain("관심종목");
  expect(preview.textContent).toContain("묶음 3건 · 겹치는 항목 1건");
  fireEvent.click(within(preview).getByRole("button", { name: "가져오기 실행" }));
  const result = await screen.findByTestId("setup-bundle-result");
  expect(result.textContent).toContain("관심종목");
  expect(transfer.execute).toHaveBeenCalledTimes(1);
  fireEvent.click(within(result).getByRole("button", { name: "닫기" }));
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "data" } });
});

test("읽을 수 없는 파일은 오류를 보이고 닫으면 데이터 메뉴로 돌아간다", async () => {
  transfer.read.mockRejectedValue(new Error("묶음 파일 형식이 아닙니다"));
  renderWithProviders(<BundleImportDetail file={FILE} />);
  await waitFor(() => expect(screen.getByText("묶음 파일 형식이 아닙니다")).toBeTruthy());
  expect(screen.queryByTestId("setup-bundle-preview")).toBeNull();
  act(() => fireEvent.click(screen.getByRole("button", { name: "닫기" })));
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "data" } });
});

test("미리보기에서 취소하면 데이터 메뉴로 돌아가고 가져오기는 하지 않는다", async () => {
  renderWithProviders(<BundleImportDetail file={FILE} />);
  fireEvent.click(within(await screen.findByTestId("setup-bundle-preview")).getByRole("button", { name: "취소" }));
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "data" } });
  expect(transfer.execute).not.toHaveBeenCalled();
});
