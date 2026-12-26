import type { CustomIndicator } from "../api/generated/CustomIndicator";
import type { CustomIndicatorInput } from "../api/generated/CustomIndicatorInput";
import { deleteCustomIndicator, fetchCustomIndicators, saveCustomIndicator } from "../api/customIndicators";
import { ApiRequestError } from "../api/http";
import { withReadRetry } from "../api/retry";
import { serverNow, useServerClock } from "../api/serverClock";
import { loadCustomDefiner } from "../lib/customDefiner";
import type { DefineCustomIndicator } from "../lib/customDefinition";
import { type CustomIndicatorDraft, type LibraryEntry, LOCAL_CUSTOM_INDICATORS_KEY, type LibraryState, MAX_CUSTOM_INDICATORS, useCustomIndicators } from "./customIndicators";
import { usePersistStore, type BootPhase } from "./persist";
import { useSelectionStore } from "./selection";

type Mode = "local" | "account";

const modeOf = (phase: BootPhase): Mode | null => (phase.kind === "restoring" ? null : phase.kind === "visitor" ? "local" : "account");

let wanted = false;
let following = false;
let loadedMode: Mode | null = null;
let generation = 0;
let loading: Promise<void> = Promise.resolve();
let docs = new Map<string, CustomIndicatorInput>();
const revisions = new Map<string, number>();
const chains = new Map<string, Promise<unknown>>();
const unsaved = new Map<string, CustomIndicatorInput | null>();
const savedAt = new Map<string, number>();
let definer: DefineCustomIndicator | null = null;
let refreshing: Promise<void> | null = null;
let changedElsewhere = false;
let changedHere = new Set<string>();

const SAVE_PAUSE_MS = 800;

interface Waiting {
  doc: CustomIndicatorInput;
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly done: Promise<void>;
  settle(sent: Promise<void>): void;
}

const CHANGED = "changed";
const otherTabs = typeof window === "undefined" || typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("vally:custom-indicators");

const waiting = new Map<string, Waiting>();
const failed = new WeakSet<CustomIndicatorInput>();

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
    return Array.isArray(parsed) ? parsed.filter(isStoredDoc).map((doc) => inputOf({ ...doc, name: doc.name.trim() })) : [];
  } catch {
    return [];
  }
}

function writeLocal(list: readonly CustomIndicatorInput[]): void {
  if (list.length === 0) localStorage.removeItem(LOCAL_CUSTOM_INDICATORS_KEY);
  else localStorage.setItem(LOCAL_CUSTOM_INDICATORS_KEY, JSON.stringify(list));
}

function inputOf({ id, name, source, look, revision, description, originSource }: CustomIndicatorInput): CustomIndicatorInput {
  const about = typeof description === "string" ? description.replace(/[\0\r\n\u2028\u2029]/g, " ").trim() : "";
  return { id, name, source, look, revision, ...(about ? { description: about } : {}), ...(typeof originSource === "string" && originSource ? { originSource } : {}) };
}

function savedState(id: string): Pick<LibraryEntry, "updatedAt" | "unsaved"> {
  const pending = unsaved.get(id);
  const updatedAt = savedAt.get(id);
  return { ...(updatedAt === undefined ? {} : { updatedAt }), ...(pending ? { unsaved: failed.has(pending) ? "failed" as const : "saving" as const } : {}) };
}

function publish(status: LibraryState["status"] = "ready"): void {
  following ||= docs.size > 0;
  if (!definer && docs.size > 0) return;
  const entries = [...docs.values()].map((doc) => ({ ...doc, ...savedState(doc.id), definition: definer?.(doc.name, doc.source) ?? null }));
  useCustomIndicators.setState({ status, entries });
}

const republish = () => publish(useCustomIndicators.getState().status);

function taken(held: CustomIndicator): CustomIndicatorInput {
  savedAt.set(held.id, held.updatedAt);
  return inputOf(held);
}

function nextRevision(previous: number): number {
  return Math.max(previous + 1, Math.floor(serverNow(useServerClock.getState().serverTimeOrigin)) + 1, Date.now() + 1);
}

async function putAccount(doc: CustomIndicatorInput, keepalive?: boolean): Promise<CustomIndicator> {
  try {
    return await saveCustomIndicator(doc, keepalive);
  } catch (error) {
    if (!(error instanceof ApiRequestError && error.code === "stale_revision")) throw error;
    const newer = Number(/revision\s+(\d+)/.exec(error.message)?.[1] ?? 0);
    const retry = { ...doc, revision: nextRevision(Math.max(doc.revision, newer)) };
    revisions.set(doc.id, retry.revision);
    return await saveCustomIndicator(retry, keepalive);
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
      account.set(local.id, taken(await saveCustomIndicator(local)));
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

const readAccount = () => withReadRetry((signal) => fetchCustomIndicators(signal), new AbortController().signal);

async function load(mode: Mode): Promise<void> {
  const current = ++generation;
  if (loadedMode !== mode) {
    docs = new Map();
    unsaved.clear();
    savedAt.clear();
    for (const id of [...waiting.keys()]) cancelWaiting(id);
    useCustomIndicators.setState({ status: "loading", entries: [] });
  }
  loadedMode = mode;
  try {
    const list = mode === "local" ? readLocalCustomIndicators() : (await readAccount()).map(taken);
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

export async function followLibrary(): Promise<void> {
  const loadedUnused = !following && loadedMode !== null;
  following = true;
  await loadLibrary(true);
  if (loadedUnused) await refreshLibrary();
}

function keptOr(read: CustomIndicatorInput): CustomIndicatorInput {
  const mine = docs.get(read.id);
  return mine && revisions.get(read.id) === read.revision ? mine : read;
}

const sameEntries = <V>(left: ReadonlyMap<string, V>, right: ReadonlyMap<string, V>): boolean =>
  left.size === right.size && [...left].every(([id, value]) => right.get(id) === value);

async function readAgain(mode: Mode): Promise<void> {
  const current = generation;
  changedHere = new Set(unsaved.keys());
  const held = mode === "account" ? await readAccount() : [];
  const next = new Map(held.map((doc) => [doc.id, keptOr(inputOf(doc))]));
  for (const local of readLocalCustomIndicators()) {
    const known = next.get(local.id);
    if (!known || known.revision < local.revision) next.set(local.id, keptOr(local));
  }
  if (next.size > 0) definer ??= await loadCustomDefiner();
  if (current !== generation) return;
  const times = new Map(held.map((doc) => [doc.id, doc.updatedAt]));
  for (const id of changedHere) {
    const mine = docs.get(id);
    const time = savedAt.get(id);
    if (mine) next.set(id, mine);
    else next.delete(id);
    if (time === undefined) times.delete(id);
    else times.set(id, time);
  }
  if (sameEntries(next, docs) && sameEntries(times, savedAt)) return;
  docs = next;
  savedAt.clear();
  for (const [id, time] of times) savedAt.set(id, time);
  for (const doc of docs.values()) revisions.set(doc.id, Math.max(doc.revision, revisions.get(doc.id) ?? 0));
  publish();
}

async function readUntilSettled(mode: Mode): Promise<void> {
  try {
    do {
      changedElsewhere = false;
      await readAgain(mode);
    } while (changedElsewhere);
  } catch (error) {
    console.warn("내 지표를 다시 읽지 못했습니다", error);
  }
}

export function refreshLibrary(): Promise<void> {
  const mode = modeOf(usePersistStore.getState().phase);
  const { status } = useCustomIndicators.getState();
  if (!following || mode === null || mode !== loadedMode || status === "loading") return Promise.resolve();
  if (status === "error") return loadLibrary(false);
  if (refreshing) return refreshing;
  const task: Promise<void> = readUntilSettled(mode).finally(() => {
    if (refreshing === task) refreshing = null;
  });
  refreshing = task;
  return task;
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

async function persist(doc: CustomIndicatorInput, keepalive?: boolean): Promise<void> {
  if (currentMode() === "local") writeLocal([...readLocalCustomIndicators().filter((held) => held.id !== doc.id), doc]);
  else savedAt.set(doc.id, (await putAccount(doc, keepalive)).updatedAt);
  otherTabs?.postMessage(CHANGED);
}

function cancelWaiting(id: string): void {
  const held = waiting.get(id);
  if (!held) return;
  waiting.delete(id);
  clearTimeout(held.timer);
  held.settle(Promise.resolve());
}

function send(id: string, keepalive?: boolean): void {
  const held = waiting.get(id);
  if (!held) return;
  waiting.delete(id);
  clearTimeout(held.timer);
  held.settle(chained(id, () => persist(held.doc, keepalive)));
}

function afterPause(doc: CustomIndicatorInput): Promise<void> {
  if (currentMode() === "local") return chained(doc.id, () => persist(doc));
  let held = waiting.get(doc.id);
  if (!held) {
    let settle!: Waiting["settle"];
    const done = new Promise<void>((resolve, reject) => {
      settle = (sent) => void sent.then(resolve, reject);
    });
    held = { doc, timer: undefined, done, settle };
    waiting.set(doc.id, held);
  }
  held.doc = doc;
  clearTimeout(held.timer);
  held.timer = setTimeout(() => send(doc.id), SAVE_PAUSE_MS);
  return held.done;
}

async function store(doc: CustomIndicatorInput): Promise<void> {
  try {
    await afterPause(doc);
  } catch (error) {
    failed.add(doc);
    republish();
    throw error;
  }
  if (unsaved.get(doc.id) === doc) unsaved.delete(doc.id);
  republish();
}

function sendWaiting(keepalive?: boolean): void {
  for (const id of [...waiting.keys()]) send(id, keepalive);
}

export function flushDocuments(keepalive?: boolean): void {
  for (const doc of unsaved.values()) {
    if (doc && failed.delete(doc)) store(doc).catch(() => {});
  }
  sendWaiting(keepalive);
}

function followOtherTabs(): void {
  const returned = () => {
    if (document.visibilityState === "visible") void refreshLibrary();
    else sendWaiting();
  };
  window.addEventListener("pagehide", () => flushDocuments(true));
  window.addEventListener("focus", returned);
  document.addEventListener("visibilitychange", returned);
  otherTabs?.addEventListener("message", () => {
    following = true;
    if (document.visibilityState !== "visible") return;
    changedElsewhere = true;
    void refreshLibrary();
  });
}

if (typeof window !== "undefined") followOtherTabs();

export async function saveDocument(input: CustomIndicatorDraft): Promise<void> {
  await loadLibrary(true);
  if (!docs.has(input.id) && docs.size >= MAX_CUSTOM_INDICATORS) {
    const message = `내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`;
    useSelectionStore.getState().showToast(message, { tone: "error" });
    throw new Error(message);
  }
  definer ??= await loadCustomDefiner();
  const revision = nextRevision(revisions.get(input.id) ?? 0);
  const doc = inputOf({ ...input, name: input.name.trim(), revision });
  revisions.set(doc.id, revision);
  docs.set(doc.id, doc);
  unsaved.set(doc.id, doc);
  changedHere.add(doc.id);
  republish();
  try {
    await store(doc);
  } catch (error) {
    if (unsaved.get(doc.id) === doc) useSelectionStore.getState().showToast(`‘${doc.name}’ 지표를 저장하지 못했습니다`, { tone: "error" });
    throw error;
  }
}

function forgetLocal(id: string): void {
  const local = readLocalCustomIndicators();
  if (local.some((doc) => doc.id === id)) writeLocal(local.filter((doc) => doc.id !== id));
}

function drop(id: string): Promise<void> {
  cancelWaiting(id);
  docs.delete(id);
  unsaved.set(id, null);
  changedHere.add(id);
  republish();
  return chained(id, async () => {
    if (currentMode() === "account") {
      await deleteCustomIndicator(id).catch((error: unknown) => {
        if (!(error instanceof ApiRequestError && error.code === "not_found")) throw error;
      });
    }
    forgetLocal(id);
    otherTabs?.postMessage(CHANGED);
  }).then(() => {
    if (unsaved.get(id) === null) unsaved.delete(id);
  });
}

export function removeDocument(id: string): void {
  const doc = docs.get(id);
  if (!doc) return;
  const restore = () => {
    const { revision: _revision, ...draft } = doc;
    void saveDocument(draft).catch(() => {});
  };
  const dropped = drop(id);
  useSelectionStore.getState().showToast(`‘${doc.name}’ 지표를 지웠습니다`, { available: () => !docs.has(id), run: restore });
  dropped.catch((error: unknown) => {
    console.warn("내 지표를 지우지 못했습니다", error);
    if (unsaved.get(id) !== null) return;
    unsaved.delete(id);
    docs.set(id, doc);
    republish();
    useSelectionStore.getState().showToast(`‘${doc.name}’ 지표를 지우지 못했습니다`, { tone: "error" });
  });
}

export async function discardDocument(id: string): Promise<void> {
  await loadLibrary(true);
  definer ??= await loadCustomDefiner();
  if (!docs.has(id)) return;
  await drop(id).catch((error: unknown) => console.warn("내 지표를 지우지 못했습니다", error));
}

export function resetCustomIndicators(): void {
  wanted = false;
  following = false;
  refreshing = null;
  changedElsewhere = false;
  changedHere = new Set();
  loadedMode = null;
  generation += 1;
  loading = Promise.resolve();
  docs = new Map();
  revisions.clear();
  chains.clear();
  unsaved.clear();
  savedAt.clear();
  for (const held of waiting.values()) clearTimeout(held.timer);
  waiting.clear();
  useCustomIndicators.setState({ status: "loading", entries: [] });
}
