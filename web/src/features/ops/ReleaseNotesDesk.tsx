import { type ReactNode, useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "../../api/http";
import {
  deleteReleaseDraft,
  fetchOpsReleaseNotes,
  publishReleaseNote,
  RELEASE_ITEM_KINDS,
  type ReleaseItem,
  type ReleaseItemKind,
  type ReleaseNote,
  retractReleaseNote,
  saveReleaseNote,
  uploadReleaseImage,
} from "../../api/releaseNotes";
import { APP_VERSION } from "../../lib/appVersion";
import { formatKstMinute } from "../../lib/time";
import { useSelectionStore } from "../../stores/selection";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { ErrorState, Skeleton } from "../overlay/State";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { RELEASE_PLACES } from "../whats-new/places";
import { ReleaseRows } from "../whats-new/ReleaseItems";
import { releaseSummary, SHOWN_ITEMS } from "../whats-new/releaseModel";
import { RELEASE_NOTES_KEY } from "../whats-new/useReleaseNotes";
import { SplitRow, SplitView } from "./SplitView";

const OPS_KEY = ["ops", "release-notes"] as const;
const VERSION_SHAPE = /^2\d{3}\.[1-9]\d?\.[1-9]\d?(\.[1-9]\d{0,2})?$/;
const IMAGE_TYPES = "image/png,image/jpeg,image/webp";
const KIND_OPTIONS = RELEASE_ITEM_KINDS.map(({ id, label }) => ({ value: id, label }));
const EMPTY_ITEM: ReleaseItem = { kind: "new", title: "", body: "", place: null, imageId: null };

type Asking = "publish" | "retract" | "delete";

const ASK_COPY = {
  publish: { title: "업데이트 글을 올릴까요?", confirm: "올리기", tone: "primary", text: "올리면 모든 회원이 볼 수 있습니다.", done: "업데이트 글을 올렸습니다" },
  retract: { title: "올린 글을 거둘까요?", confirm: "거두기", tone: "danger", text: "거두면 초안으로 돌아가고 회원에게 보이지 않습니다.", done: "업데이트 글을 거두었습니다" },
  delete: { title: "초안을 지울까요?", confirm: "지우기", tone: "danger", text: "지운 초안은 되돌릴 수 없습니다.", done: "초안을 지웠습니다" },
} as const satisfies Record<Asking, { title: string; confirm: string; tone: "primary" | "danger"; text: string; done: string }>;

const failureText = (error: unknown, fallback: string): string => (error instanceof ApiRequestError ? error.message : fallback);

interface ItemEditorProps {
  readonly item: ReleaseItem;
  readonly index: number;
  onChange(item: ReleaseItem): void;
  onRaise(): void;
  onRemove(): void;
  onFail(text: string): void;
}

function ItemEditor({ item, index, onChange, onRaise, onRemove, onFail }: ItemEditorProps) {
  const ids = useId();
  const [uploading, setUploading] = useState(false);
  const upload = async (picked: File | undefined) => {
    if (picked === undefined) return;
    setUploading(true);
    try {
      onChange({ ...item, imageId: (await uploadReleaseImage(picked)).id });
    } catch (error) {
      onFail(failureText(error, "그림을 올리지 못했습니다"));
    } finally {
      setUploading(false);
    }
  };
  return (
    <li className="ops-release-item" aria-label={`${index + 1}번째 내용`}>
      <div className="ops-release-item-head">
        <Segmented<ReleaseItemKind> label="종류" variant="plain" size="sm" options={KIND_OPTIONS} value={item.kind} onChange={(kind) => onChange({ ...item, kind })} />
        <div className="ops-actions">
          {index > 0 && <button type="button" className="btn-ghost btn-sm" onClick={onRaise}>위로</button>}
          <button type="button" className="btn-ghost btn-sm" onClick={onRemove}>빼기</button>
        </div>
      </div>
      <input type="text" className="ui-field" aria-label="이름" placeholder="이름" maxLength={60} value={item.title} onChange={(event) => onChange({ ...item, title: event.target.value })} />
      <input type="text" className="ui-field" aria-label="설명" placeholder="한 문장 설명" maxLength={300} value={item.body} onChange={(event) => onChange({ ...item, body: event.target.value })} />
      <div className="ops-actions">
        <select className="ui-field" aria-label="여는 화면" value={item.place ?? ""} onChange={(event) => onChange({ ...item, place: event.target.value || null })}>
          <option value="">여는 화면 없음</option>
          {RELEASE_PLACES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        <label htmlFor={`${ids}-image`} className="btn btn-sm">{uploading ? "올리는 중" : item.imageId === null ? "그림 넣기" : "그림 바꾸기"}</label>
        <input id={`${ids}-image`} type="file" className="sr-only" accept={IMAGE_TYPES} disabled={uploading} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = ""; }} />
        {item.imageId !== null && <button type="button" className="btn-ghost btn-sm" onClick={() => onChange({ ...item, imageId: null })}>그림 빼기</button>}
      </div>
    </li>
  );
}

interface EditorProps {
  readonly note: ReleaseNote | null;
  readonly taken: readonly string[];
  onSaved(version: string | null): Promise<void>;
}

function ReleaseEditor({ note, taken, onSaved }: EditorProps) {
  const ids = useId();
  const showToast = useSelectionStore((s) => s.showToast);
  const [version, setVersion] = useState(note?.version ?? (VERSION_SHAPE.test(APP_VERSION) && !taken.includes(APP_VERSION) ? APP_VERSION : ""));
  const [big, setBig] = useState(note?.big ?? false);
  const [items, setItems] = useState<readonly ReleaseItem[]>(note?.items ?? [EMPTY_ITEM]);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const published = note?.publishedAtMs != null;

  const change = (next: readonly ReleaseItem[]) => {
    setItems(next);
    setError(null);
  };
  const replaceAt = (index: number, item: ReleaseItem) => change(items.map((old, at) => (at === index ? item : old)));
  const raise = (index: number) => change(items.map((old, at) => (at === index - 1 ? items[index]! : at === index ? items[index - 1]! : old)));

  const problem = (): string | null => {
    if (!VERSION_SHAPE.test(version)) return "버전은 2027.1.2 또는 2027.1.2.2처럼 적습니다";
    if (note === null && taken.includes(version)) return "이미 있는 버전입니다. 목록에서 골라 고칩니다";
    return items.some((item) => item.title.trim() === "") ? "비어 있는 이름이 있습니다" : null;
  };
  const save = async (): Promise<boolean> => {
    const wrong = problem();
    setError(wrong);
    if (wrong !== null) return false;
    await saveReleaseNote(version, { big, items });
    return true;
  };
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (failure) {
      setError(failureText(failure, "저장하지 못했습니다"));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  const saveOnly = () => attempt(async () => {
    if (!(await save())) return;
    showToast("저장했습니다", { tone: "success" });
    await onSaved(version);
  });
  const confirm = (kind: Asking) => attempt(async () => {
    if (kind === "publish") {
      if (!(await save())) return;
      await publishReleaseNote(version);
    } else {
      await (kind === "retract" ? retractReleaseNote(version) : deleteReleaseDraft(version));
    }
    showToast(ASK_COPY[kind].done, { tone: "success" });
    await onSaved(kind === "delete" ? null : version);
  });

  return (
    <>
      <div className="ops-pane-head">
        <h2 className="page-part-title ops-pane-title">{note === null ? "새 업데이트 글" : <span className="num">{note.version}</span>}</h2>
        {published && <button type="button" className="btn-danger btn-sm" disabled={busy} onClick={() => setAsking("retract")}>거두기</button>}
        {note !== null && !published && <button type="button" className="btn-danger btn-sm" disabled={busy} onClick={() => setAsking("delete")}>지우기</button>}
      </div>
      {note === null && (
        <div className="ops-actions">
          <label htmlFor={`${ids}-version`} className="ops-form-label">버전</label>
          <input id={`${ids}-version`} type="text" className="ui-field num" placeholder="2027.1.2" value={version} onChange={(event) => { setVersion(event.target.value.trim()); setError(null); }} />
        </div>
      )}
      <Switch checked={big} label="크게 알리기" onChange={setBig} />
      <p className="ops-note">켜면 거래일 20:00 뒤와 휴일에 위에서 {SHOWN_ITEMS}개를 차트 창에 한 번 보여 줍니다</p>
      <ol className="ops-release-items" aria-label="내용">
        {items.map((item, index) => (
          <ItemEditor
            key={index}
            item={item}
            index={index}
            onChange={(next) => replaceAt(index, next)}
            onRaise={() => raise(index)}
            onRemove={() => change(items.filter((_, at) => at !== index))}
            onFail={setError}
          />
        ))}
      </ol>
      <div className="ops-actions">
        <button type="button" className="btn btn-sm" disabled={items.length >= 40} onClick={() => change([...items, EMPTY_ITEM])}>내용 더하기</button>
      </div>
      {error !== null && <p role="alert" className="ops-error">{error}</p>}
      <div className="ops-actions">
        <button type="button" className={published ? "btn-primary" : "btn"} disabled={busy} onClick={() => void saveOnly()}>저장</button>
        {!published && <button type="button" className="btn-primary" disabled={busy || items.length === 0} onClick={() => setAsking("publish")}>올리기</button>}
      </div>
      <section aria-label="사용자에게 보이는 모습" className="ops-release-preview">
        <h3 className="ops-subtitle">사용자에게 보이는 모습</h3>
        <ReleaseRows still items={items.slice(0, SHOWN_ITEMS)} />
      </section>
      {asking !== null && (
        <ConfirmDialog title={ASK_COPY[asking].title} confirmLabel={ASK_COPY[asking].confirm} tone={ASK_COPY[asking].tone} busy={busy} onConfirm={() => void confirm(asking)} onCancel={() => setAsking(null)}>
          <p className="ops-confirm-line">{ASK_COPY[asking].text}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

export function ReleaseNotesDesk({ filter }: { readonly filter: ReactNode }) {
  const client = useQueryClient();
  const notes = useQuery({ queryKey: OPS_KEY, queryFn: ({ signal }) => fetchOpsReleaseNotes(signal), staleTime: 10_000, refetchOnWindowFocus: false });
  const [version, setVersion] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const releases = notes.data?.releases ?? [];
  const draft = releases.find((release) => release.publishedAtMs === null)?.version ?? null;
  useEffect(() => {
    if (draft !== null) setVersion((current) => current ?? draft);
  }, [draft]);
  const note = releases.find((release) => release.version === version) ?? null;
  const view = (next: string | null) => {
    setVersion(next);
    setOpened(true);
  };
  const saved = async (next: string | null) => {
    await Promise.all([client.invalidateQueries({ queryKey: OPS_KEY }), client.invalidateQueries({ queryKey: RELEASE_NOTES_KEY })]);
    setVersion(next);
  };
  const list = (
    <>
      <div className="ops-filter">
        {filter}
        <button type="button" className="btn btn-sm" onClick={() => view(null)}>새 글</button>
      </div>
      {notes.isPending ? (
        <Skeleton label="업데이트 글을 불러오는 중" shape="row" rows={4} />
      ) : notes.isError ? (
        <ErrorState message="업데이트 글을 불러오지 못했습니다" retry={() => void notes.refetch()} />
      ) : releases.length === 0 ? (
        <p className="ops-none">업데이트 글이 없습니다. 배포하면 글이 올라옵니다</p>
      ) : (
        <ul className="ops-rows" aria-label="업데이트 글">
          <SlidingPlate as="li" soft />
          {releases.map((release) => (
            <SplitRow
              key={release.version}
              title={release.version}
              state={release.publishedAtMs === null ? "초안" : "올림"}
              tone={release.publishedAtMs === null ? "warn" : "ok"}
              detail={releaseSummary(release)}
              aside={release.publishedAtMs === null ? "" : formatKstMinute(release.publishedAtMs / 1000)}
              current={release.version === version}
              onSelect={() => view(release.version)}
            />
          ))}
        </ul>
      )}
    </>
  );
  return (
    <SplitView
      opened={opened}
      onBack={() => setOpened(false)}
      list={list}
      detail={notes.isPending ? null : <ReleaseEditor key={note === null ? "new" : `${note.version}-${note.publishedAtMs}`} note={note} taken={releases.map((release) => release.version)} onSaved={saved} />}
    />
  );
}
