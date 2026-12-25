import { create } from "zustand";
import { BIG_TRADE_CLIP_SEC, clipOf, clipSeconds, cutClip, MAX_CLIP_SEC, type SoundClip } from "../lib/sound/clip";

const DATABASE = "vally-sounds";
const STORE = "sounds";
const DECODE_RATE = 44_100;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MIN_CUT_SEC = 0.05;
export { BIG_TRADE_CLIP_SEC };

interface StoredSound {
  readonly id: string;
  readonly name: string;
  readonly bytes: ArrayBuffer;
  readonly startSec: number;
  readonly endSec: number;
  readonly addedAt: number;
}

export interface MySound {
  readonly id: string;
  readonly name: string;
  readonly clip: SoundClip;
}

interface MySoundsState {
  readonly sounds: readonly MySound[];
}

export const useMySoundsStore = create<MySoundsState>()(() => ({ sounds: [] }));

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function decode(bytes: ArrayBuffer): Promise<SoundClip | null> {
  const buffer = await new OfflineAudioContext(1, 1, DECODE_RATE).decodeAudioData(bytes.slice(0));
  return clipOf(buffer);
}

async function restore(stored: StoredSound): Promise<MySound | null> {
  const clip = await decode(stored.bytes).catch(() => null);
  return clip === null ? null : { id: stored.id, name: stored.name, clip: cutClip(clip, stored.startSec, stored.endSec) };
}

export async function loadMySounds(): Promise<void> {
  const stored = await withStore<StoredSound[]>("readonly", (store) => store.getAll());
  const known = new Map(useMySoundsStore.getState().sounds.map((sound) => [sound.id, sound]));
  const sounds = await Promise.all([...stored].sort((a, b) => a.addedAt - b.addedAt).map((entry) => known.get(entry.id) ?? restore(entry)));
  useMySoundsStore.setState({ sounds: sounds.filter((sound) => sound !== null) });
}

export async function mySoundClip(id: string): Promise<SoundClip | null> {
  const known = useMySoundsStore.getState().sounds.find((sound) => sound.id === id);
  if (known !== undefined) return known.clip;
  const stored = await withStore<StoredSound | undefined>("readonly", (store) => store.get(id));
  return stored === undefined ? null : (await restore(stored))?.clip ?? null;
}

const nameOfFile = (file: File): string => file.name.replace(/\.[^.]+$/, "");

export async function addMySound(file: File): Promise<MySound | null> {
  if (file.size > MAX_FILE_BYTES) return null;
  const bytes = await file.arrayBuffer();
  const whole = await decode(bytes).catch(() => null);
  if (whole === null) return null;
  const clip = clipSeconds(whole) > MAX_CLIP_SEC ? cutClip(whole, whole.startSec, whole.startSec + MAX_CLIP_SEC) : whole;
  const sound: MySound = { id: crypto.randomUUID(), name: nameOfFile(file), clip };
  const stored: StoredSound = { id: sound.id, name: sound.name, bytes, startSec: clip.startSec, endSec: clip.endSec, addedAt: Date.now() };
  await withStore("readwrite", (store) => store.put(stored));
  useMySoundsStore.setState(({ sounds }) => ({ sounds: [...sounds, sound] }));
  return sound;
}

export function cutMySound(id: string, startSec: number, endSec: number): void {
  useMySoundsStore.setState(({ sounds }) => ({ sounds: sounds.map((sound) => (sound.id === id ? { ...sound, clip: cutClip(sound.clip, startSec, endSec) } : sound)) }));
}

export async function saveMySoundCut(id: string): Promise<void> {
  const sound = useMySoundsStore.getState().sounds.find((entry) => entry.id === id);
  const stored = await withStore<StoredSound | undefined>("readonly", (store) => store.get(id));
  if (sound === undefined || stored === undefined) return;
  await withStore("readwrite", (store) => store.put({ ...stored, startSec: sound.clip.startSec, endSec: sound.clip.endSec }));
}

export async function removeMySound(id: string): Promise<() => Promise<void>> {
  const stored = await withStore<StoredSound | undefined>("readonly", (store) => store.get(id));
  await withStore("readwrite", (store) => store.delete(id));
  useMySoundsStore.setState(({ sounds }) => ({ sounds: sounds.filter((sound) => sound.id !== id) }));
  return async () => {
    if (stored === undefined) return;
    await withStore("readwrite", (store) => store.put(stored));
    await loadMySounds();
  };
}
