import type { CustomIndicatorInput } from "../api/generated/CustomIndicatorInput";
import { deleteCustomIndicator, fetchCustomIndicators, saveCustomIndicator } from "../api/customIndicators";
import { ApiRequestError } from "../api/http";
import { withReadRetry } from "../api/retry";
import { serverNow, useServerClock } from "../api/serverClock";
import { loadCustomDefiner } from "../lib/customDefiner";
import type { DefineCustomIndicator } from "../lib/customDefinition";
import { type CustomIndicatorDraft, LOCAL_CUSTOM_INDICATORS_KEY, type LibraryState, MAX_CUSTOM_INDICATORS, useCustomIndicators } from "./customIndicators";
import { usePersistStore, type BootPhase } from "./persist";
import { useSelectionStore } from "./selection";

type Mode = "local" | "account";

const modeOf = (phase: BootPhase): Mode | null => (phase.kind === "restoring" ? null : phase.kind === "visitor" ? "local" : "account");

let wanted = false;
let loadedMode: Mode | null = null;
let generation = 0;
let loading: Promise<void> = Promise.resolve();
let docs = new Map<string, CustomIndicatorInput>();
const revisions = new Map<string, number>();
const chains = new Map<string, Promise<unknown>>();
const unsaved = new Map<string, CustomIndicatorInput | null>();
let definer: DefineCustomIndicator | null = null;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isStoredDoc(value: unknown): value is CustomIndicatorInput {
  if (!isRecord(value) || !isRecord(value.look)) return false;
  return typeof value.id === "string" && value.id !== ""
    && typeof value.name === "string"
    && typeof value.source === "string"
    && typeof value.revision === "number"
    && Array.isArray(value.look.plots)
    && value.look.plots.every((plot) => isRecord(plot) && typeof plot.label === "string");
}

export function readLocalCustomIndicators(): CustomIndicatorInput[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LOCAL_CUSTOM_INDICATORS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isStoredDoc) : [];
  } catch {
    return [];
  }
}

function writeLocal(list: readonly CustomIndicatorInput[]): void {
  if (list.length === 0) localStorage.removeItem(LOCAL_CUSTOM_INDICATORS_KEY);
  else localStorage.setItem(LOCAL_CUSTOM_INDICATORS_KEY, JSON.stringify(list));
}

const inputOf = ({ id, name, source, look, revision }: CustomIndicatorInput): CustomIndicatorInput => ({ id, name, source, look, revision });

function publish(status: LibraryState["status"] = "ready"): void {
  if (!definer && docs.size > 0) return;
  const entries = [...docs.values()].map((doc) => ({ ...doc, definition: definer?.(doc.name, doc.source) ?? null }));
  useCustomIndicators.setState({ status, entries });
}

function nextRevision(previous: number): number {
  return Math.max(previous + 1, Math.floor(serverNow(useServerClock.getState().serverTimeOrigin)) + 1, Date.now() + 1);
}

async function putAccount(doc: CustomIndicatorInput): Promise<CustomIndicatorInput> {
  try {
    return inputOf(await saveCustomIndicator(doc));
  } catch (error) {
    if (!(error instanceof ApiRequestError && error.code === "stale_revision")) throw error;
    const newer = Number(/revision\s+(\d+)/.exec(error.message)?.[1] ?? 0);
    const retry = { ...doc, revision: nextRevision(Math.max(doc.revision, newer)) };
    revisions.set(doc.id, retry.revision);
    return inputOf(await saveCustomIndicator(retry));
  }
}

async function migrate(account: Map<string, CustomIndicatorInput>): Promise<void> {
  const done = new Map<string, number>();
  for (const local of readLocalCustomIndicators()) {
    const held = account.get(local.id);
    if (held && held.revision >= local.revision) {
      done.set(local.id, local.revision);
      continue;
    }
    try {
      account.set(local.id, inputOf(await saveCustomIndicator(local)));
      done.set(local.id, local.revision);
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "stale_revision") done.set(local.id, local.revision);
      else {
        account.set(local.id, local);
        console.warn(`내 지표를 계정으로 옮기지 못했습니다: ${local.name}`, error);
      }
    }
  }
  if (done.size > 0) writeLocal(readLocalCustomIndicators().filter((doc) => done.get(doc.id) !== doc.revision));
}

async function load(mode: Mode): Promise<void> {
  const current = ++generation;
  if (loadedMode !== mode) {
    docs = new Map();
    unsaved.clear();
    useCustomIndicators.setState({ status: "loading", entries: [] });
  }
  loadedMode = mode;
  try {
    const list = mode === "local" ? readLocalCustomIndicators() : (await withReadRetry((signal) => fetchCustomIndicators(signal), new AbortController().signal)).map(inputOf);
    const next = new Map(list.map((doc) => [doc.id, doc]));
    if (mode === "account") await migrate(next);
    if (next.size > 0 || unsaved.size > 0) definer ??= await loadCustomDefiner();
    if (current !== generation) return;
    for (const [id, doc] of unsaved) {
      if (doc) next.set(id, doc);
      else next.delete(id);
    }
    docs = next;
    for (const doc of docs.values()) revisions.set(doc.id, Math.max(doc.revision, revisions.get(doc.id) ?? 0));
    publish();
  } catch (error) {
    if (current !== generation) return;
    console.warn("내 지표를 불러오지 못했습니다", error);
    useCustomIndicators.setState({ status: "error", entries: useCustomIndicators.getState().entries });
  }
}

function sync(): void {
  const mode = modeOf(usePersistStore.getState().phase);
  if (mode === null) return;
  if (mode === loadedMode && useCustomIndicators.getState().status !== "error") return;
  if (!wanted && loadedMode === null && !(mode === "account" && readLocalCustomIndicators().length > 0)) return;
  loading = load(mode);
}

export function loadLibrary(explicit: boolean): Promise<void> {
  wanted ||= explicit;
  sync();
  return loading;
}

usePersistStore.subscribe((state, previous) => {
  if (state.phase !== previous.phase) sync();
});

function chained<T>(id: string, run: () => Promise<T>): Promise<T> {
  const next = (chains.get(id) ?? Promise.resolve()).then(run, run);
  chains.set(id, next.catch(() => {}));
  return next;
}

const currentMode = (): Mode => modeOf(usePersistStore.getState().phase) ?? "account";

async function persist(doc: CustomIndicatorInput): Promise<void> {
  if (currentMode() === "local") writeLocal([...readLocalCustomIndicators().filter((held) => held.id !== doc.id), doc]);
  else await putAccount(doc);
}

export async function saveDocument(input: CustomIndicatorDraft): Promise<void> {
  await loadLibrary(true);
  if (!docs.has(input.id) && docs.size >= MAX_CUSTOM_INDICATORS) {
    const message = `내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`;
    useSelectionStore.getState().showToast(message, { tone: "error" });
    throw new Error(message);
  }
  definer ??= await loadCustomDefiner();
  const revision = nextRevision(revisions.get(input.id) ?? 0);
  const doc: CustomIndicatorInput = { ...input, revision };
  revisions.set(doc.id, revision);
  docs.set(doc.id, doc);
  unsaved.set(doc.id, doc);
  publish(useCustomIndicators.getState().status);
  try {
    await chained(doc.id, () => persist(doc));
    if (unsaved.get(doc.id) === doc) unsaved.delete(doc.id);
  } catch (error) {
    if (unsaved.get(doc.id) === doc) useSelectionStore.getState().showToast(`‘${doc.name}’ 지표를 저장하지 못했습니다`, { tone: "error" });
    throw error;
  }
}

export function removeDocument(id: string): void {
  const doc = docs.get(id);
  if (!doc) return;
  docs.delete(id);
  unsaved.set(id, null);
  publish(useCustomIndicators.getState().status);
  let undone = false;
  const restore = () => {
    undone = true;
    void saveDocument({ id: doc.id, name: doc.name, source: doc.source, look: doc.look }).catch(() => {});
  };
  useSelectionStore.getState().showToast(`‘${doc.name}’ 지표를 지웠습니다`, { available: () => !undone, run: restore });
  void chained(id, async () => {
    if (currentMode() === "local") writeLocal(readLocalCustomIndicators().filter((held) => held.id !== id));
    else await deleteCustomIndicator(id);
  }).then(
    () => {
      if (unsaved.get(id) === null) unsaved.delete(id);
    },
    (error: unknown) => {
      console.warn("내 지표를 지우지 못했습니다", error);
      if (undone || unsaved.get(id) !== null) return;
      unsaved.delete(id);
      docs.set(id, doc);
      publish(useCustomIndicators.getState().status);
      useSelectionStore.getState().showToast(`‘${doc.name}’ 지표를 지우지 못했습니다`, { tone: "error" });
    },
  );
}

export function resetCustomIndicators(): void {
  wanted = false;
  loadedMode = null;
  generation += 1;
  loading = Promise.resolve();
  docs = new Map();
  revisions.clear();
  chains.clear();
  unsaved.clear();
  useCustomIndicators.setState({ status: "loading", entries: [] });
}
