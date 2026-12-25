import { create } from "zustand";
import type { AuditEntry } from "../api/generated/contract/AuditEntry";
import type { AuditPage } from "../api/generated/contract/AuditPage";
import type { ClientApp } from "../api/generated/contract/ClientApp";
import type { ClientDevice } from "../api/generated/contract/ClientDevice";
import type { ClientOs } from "../api/generated/contract/ClientOs";
import { fetchAuditPage, MAX_AUDIT_PAGE } from "./audit";

export interface RefusalProgress {
  readonly blobDeleted: boolean;
  readonly othersLoggedOut: boolean;
}

export interface NewDevice {
  readonly deviceKey: string;
  readonly atMs: number;
  readonly device: ClientDevice | null;
  readonly refusal: RefusalProgress | null;
}

export interface NewDeviceLedger {
  readonly cursor: number;
  readonly joined: boolean;
  readonly confirmed: readonly string[];
  readonly waiting: readonly NewDevice[];
}

export const EMPTY_LEDGER: NewDeviceLedger = { cursor: 0, joined: false, confirmed: [], waiting: [] };

const OS_LABEL: Readonly<Record<ClientOs, string | null>> = { windows: "Windows", macos: "macOS", linux: "Linux", android: "Android", ios: "iOS", other: null };
const APP_LABEL: Readonly<Record<ClientApp, string | null>> = { desktop: "리트레이딩 앱", chrome: "Chrome", edge: "Edge", safari: "Safari", firefox: "Firefox", samsung: "삼성 인터넷", whale: "네이버 웨일", other: null };

export function deviceText(device: ClientDevice | null): string {
  const names = device === null ? [] : [OS_LABEL[device.os], APP_LABEL[device.app]].filter((name) => name != null);
  return names.length > 0 ? names.join(" · ") : "알 수 없음";
}

const without = (waiting: readonly NewDevice[], deviceKey: string): readonly NewDevice[] => waiting.filter((item) => item.deviceKey !== deviceKey);

export function readEntry(ledger: NewDeviceLedger, entry: AuditEntry, own: string): NewDeviceLedger {
  if (entry.event.type !== "vault_sync" || entry.deviceKey === undefined) return ledger;
  if (entry.deviceKey === own) return ledger.joined ? ledger : { ...ledger, joined: true };
  if (!ledger.joined || entry.event.action !== "downloaded" || ledger.confirmed.includes(entry.deviceKey)) return ledger;
  const refusal = ledger.waiting.find((item) => item.deviceKey === entry.deviceKey)?.refusal ?? null;
  const found: NewDevice = { deviceKey: entry.deviceKey, atMs: entry.atMs, device: entry.event.device ?? null, refusal };
  return { ...ledger, waiting: [...without(ledger.waiting, found.deviceKey), found] };
}

export type ReadAuditPage = (after: number, limit: number) => Promise<AuditPage>;

interface AuditScan {
  readonly rewound: boolean;
  readonly entries: readonly AuditEntry[];
}

async function readAfter(account: string, start: number, readPage: ReadAuditPage): Promise<AuditScan> {
  let cursor = start;
  let rewound = false;
  const entries: AuditEntry[] = [];
  for (;;) {
    const page = await readPage(cursor, MAX_AUDIT_PAGE);
    if (page.account !== account) throw new Error("다른 계정의 기록입니다");
    if (page.headSeq < cursor) {
      cursor = 0;
      rewound = true;
      entries.length = 0;
      continue;
    }
    for (const record of page.records) {
      entries.push(JSON.parse(record.entry) as AuditEntry);
      cursor = record.seq;
    }
    if (!page.more || page.records.length === 0) return { rewound, entries };
  }
}

function applyScan(ledger: NewDeviceLedger, scan: AuditScan, start: number, own: string): NewDeviceLedger {
  if (scan.rewound && ledger.cursor !== start) return ledger;
  const base = scan.rewound ? { ...ledger, cursor: 0, joined: false } : ledger;
  return scan.entries.filter((entry) => entry.seq > base.cursor).reduce((next, entry) => ({ ...readEntry(next, entry, own), cursor: entry.seq }), base);
}

const ledgerKey = (account: string): string => `tikk.vault-sync.devices.${account}`;

function readLedger(account: string): NewDeviceLedger {
  try {
    const text = localStorage.getItem(ledgerKey(account));
    return text === null ? EMPTY_LEDGER : { ...EMPTY_LEDGER, ...(JSON.parse(text) as Partial<NewDeviceLedger>) };
  } catch {
    return EMPTY_LEDGER;
  }
}

interface NewDeviceStore {
  readonly account: string | null;
  readonly ledger: NewDeviceLedger;
  open(account: string | null): void;
}

export const useNewDeviceStore = create<NewDeviceStore>()((set) => ({
  account: null,
  ledger: EMPTY_LEDGER,
  open: (account) => set({ account, ledger: account === null ? EMPTY_LEDGER : readLedger(account) }),
}));

function change(account: string, next: (ledger: NewDeviceLedger) => NewDeviceLedger): void {
  const ledger = next(readLedger(account));
  if (useNewDeviceStore.getState().account === account) useNewDeviceStore.setState({ ledger });
  try {
    localStorage.setItem(ledgerKey(account), JSON.stringify(ledger));
  } catch {
    return;
  }
}

export function watchOtherTabs(): () => void {
  const reload = (event: StorageEvent) => {
    const { account, open } = useNewDeviceStore.getState();
    if (account !== null && (event.key === null || event.key === ledgerKey(account))) open(account);
  };
  window.addEventListener("storage", reload);
  return () => window.removeEventListener("storage", reload);
}

export async function checkNewDevices(account: string, own: string, readPage: ReadAuditPage = fetchAuditPage): Promise<void> {
  const start = readLedger(account).cursor;
  const scan = await readAfter(account, start, readPage);
  change(account, (latest) => applyScan(latest, scan, start, own));
}

export const confirmDevice = (account: string, deviceKey: string): void =>
  change(account, (ledger) => ({ ...ledger, confirmed: [...ledger.confirmed.filter((key) => key !== deviceKey), deviceKey], waiting: without(ledger.waiting, deviceKey) }));

export const refuseDevice = (account: string, deviceKey: string, done: Partial<RefusalProgress> = {}): void =>
  change(account, (ledger) => ({
    ...ledger,
    waiting: ledger.waiting.map((item) => (item.deviceKey === deviceKey ? { ...item, refusal: { blobDeleted: false, othersLoggedOut: false, ...item.refusal, ...done } } : item)),
  }));

export const finishRefusal = (account: string, deviceKey: string): void => change(account, (ledger) => ({ ...ledger, waiting: without(ledger.waiting, deviceKey) }));
