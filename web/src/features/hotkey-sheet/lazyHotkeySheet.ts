import { lazyDialog } from "../shell/lazyDialog";

export const LazyHotkeySheet = lazyDialog("hotkey-sheet", () => import("./HotkeySheet").then((module) => module.HotkeySheet));
