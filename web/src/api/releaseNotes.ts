import { deleteJson, getJson, postBlob, sendNoContent } from "./http";

export const RELEASE_ITEM_KINDS = [
  { id: "new", label: "새로 생김" },
  { id: "changed", label: "달라짐" },
  { id: "fixed", label: "고침" },
] as const;

export type ReleaseItemKind = (typeof RELEASE_ITEM_KINDS)[number]["id"];

export interface ReleaseItem {
  readonly kind: ReleaseItemKind;
  readonly title: string;
  readonly body: string;
  readonly place: string | null;
  readonly imageId: string | null;
}

export interface ReleaseNote {
  readonly version: string;
  readonly big: boolean;
  readonly items: readonly ReleaseItem[];
  readonly publishedAtMs: number | null;
}

export interface ReleaseNotes {
  readonly releases: readonly ReleaseNote[];
  readonly readThroughMs: number;
  readonly popupThroughMs: number;
}

export type ReleaseMark = "read" | "popup";

const opsPath = (version: string, action = ""): string => `/v1/ops/release-notes/${encodeURIComponent(version)}${action}`;

export const releaseImageUrl = (id: string): string => `/v1/release-notes/images/${encodeURIComponent(id)}`;

export async function fetchReleaseNotes(signal?: AbortSignal): Promise<ReleaseNotes> {
  const notes = await getJson<Partial<ReleaseNotes>>("/v1/release-notes", signal);
  if (!Array.isArray(notes.releases)) throw new Error("업데이트 글의 모양이 다릅니다");
  return { releases: notes.releases, readThroughMs: notes.readThroughMs ?? 0, popupThroughMs: notes.popupThroughMs ?? 0 };
}

export const markReleaseNotes = (mark: ReleaseMark, throughMs: number): Promise<void> =>
  sendNoContent("POST", "/v1/release-notes/marks", JSON.stringify({ mark, throughMs }));

export const fetchOpsReleaseNotes = (signal?: AbortSignal): Promise<{ readonly releases: readonly ReleaseNote[] }> =>
  getJson<{ readonly releases: readonly ReleaseNote[] }>("/v1/ops/release-notes", signal);

export const saveReleaseNote = (version: string, note: Pick<ReleaseNote, "big" | "items">): Promise<void> =>
  sendNoContent("PUT", opsPath(version), JSON.stringify(note));

export const publishReleaseNote = (version: string): Promise<void> => sendNoContent("POST", opsPath(version, "/publish"), "{}");

export const retractReleaseNote = (version: string): Promise<void> => sendNoContent("POST", opsPath(version, "/retract"), "{}");

export const deleteReleaseDraft = (version: string): Promise<void> => deleteJson(opsPath(version));

export const uploadReleaseImage = (file: Blob): Promise<{ readonly id: string }> => postBlob<{ readonly id: string }>("/v1/ops/release-notes/images", file);
