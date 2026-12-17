// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Watchlists } from "../api/generated/Watchlists";
import { sendJson } from "../api/http";
import { windowId } from "../layout/kinds";
import { startAutosave, type Autosave } from "../persist/autosave";
import { createLayoutReceipt } from "../persist/layoutReceipt";
import { usePersistStore } from "../stores/persist";
import { useSelectionStore } from "../stores/selection";
import { useWatchlistStore } from "../stores/watchlist";
import { renderWithProviders } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { ShellAlertButton } from "../features/status/ShellAlertButton";
import { THEME_WATCH_PACKS, WATCH_PACKS } from "./watchPacks";
import { WatchPanel } from "../features/watch/Watchlist";

let server: Watchlists;
let autosave: Autosave;

beforeEach(() => {
  server = { revision: 10, lists: [{ id: "main", name: "기본", symbols: [], groups: [{ id: "g-main", name: "기본", symbols: [] }] }] };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).startsWith("/api/quotes")) return Response.json([]);
      if (init?.method === "PUT") {
        server = structuredClone(JSON.parse(String(init.body ?? "{}")) as Watchlists);
        return Response.json(server);
      }
      return Response.json(structuredClone(server));
    }),
  );
  useWatchlistStore.getState().load(structuredClone(server.lists), server.revision);
  usePersistStore.getState().setSave("watchlist", { kind: "idle" });
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
  autosave = startAutosave({
    put: (path, body, opts) => sendJson("PUT", path, body, opts),
    toast: (text) => useSelectionStore.getState().showToast(text),
    revisions: { layout: 0, ui: 0, watchlist: server.revision },
    receipt: createLayoutReceipt(),
  });
});

afterEach(() => {
  autosave.stop();
});

resetDomAfterEach();

test("관심종목 빈 상태에서 묶음 칩을 누르면 종목과 그룹이 들어가고 되돌리기가 된다", async () => {
  renderWithProviders(
    <>
      <ShellAlertButton variant="desktop" />
      <WatchPanel id={windowId("watch-1")} />
    </>,
  );

  const packGroup = screen.getByRole("group", { name: "관심종목 묶음 넣기" });
  expect(packGroup.querySelectorAll("button[data-watch-pack]")).toHaveLength(WATCH_PACKS.length);

  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  fireEvent.click(packGroup.querySelector('button[data-watch-pack="semi"]')!);

  const list = useWatchlistStore.getState().lists[0]!;
  expect(list.symbols).toEqual([...semi.codes]);
  expect(list.groups).toHaveLength(1);
  expect(list.groups[0]?.name).toBe("반도체");

  const undoButton = await screen.findByRole("button", { name: "되돌리기" });
  fireEvent.click(undoButton);

  await waitFor(() => {
    expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual([]);
    expect(useWatchlistStore.getState().lists[0]?.groups).toEqual([{ id: "g-main", name: "기본", symbols: [] }]);
  });
});
