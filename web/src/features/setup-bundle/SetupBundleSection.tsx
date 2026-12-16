import { useRef, useState } from "react";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { openSystemSettings } from "../system-settings/open";
import { Notice } from "../ui/Notice";
import { dateStamp, downloadJson } from "./download";
import { exportBundle } from "./transfer";
import { BUNDLE_IMPORT_TITLE } from "./types";
import "../system-settings/data-tab.css";

type ExportPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "exporting" }
  | { readonly kind: "exported"; readonly documentCount: number; readonly fileName: string };

export function SetupBundleSection() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<ExportPhase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);

  const onExport = async () => {
    setError(null);
    setPhase({ kind: "exporting" });
    try {
      const exported = await exportBundle();
      const fileName = `vally-setup-${dateStamp()}.json`;
      downloadJson(exported.bundle, fileName);
      setPhase({ kind: "exported", documentCount: exported.bundle.documents.length, fileName });
    } catch (e) {
      setError(e instanceof Error ? e.message : "셋업을 내보내지 못했습니다");
      setPhase({ kind: "idle" });
    }
  };

  const onSelectFile = (file: File | null) => {
    if (fileInput.current) fileInput.current.value = "";
    if (file !== null) openSystemSettings({ kind: "bundle-import", file });
  };

  return (
    <div className="sys-stack" data-testid="setup-bundle-section">
      <section aria-label="셋업 내보내기" className="sys-section">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-m font-semibold text-text">셋업 내보내기</h3>
            <p className="text-s mt-0.5 text-text-2">관심종목·조건식·레이아웃·그리기·화면 상태·히트맵 테마·전략·유사 패턴·매매 복기 메모를 JSON 묶음으로 내려받습니다.</p>
          </div>
          <button type="button" className="btn flex-none" disabled={phase.kind === "exporting"} onClick={() => void onExport()}>
            {phase.kind === "exporting" ? "내보내는 중…" : "셋업 내보내기"}
          </button>
        </div>
        {phase.kind === "exported" && (
          <Notice tone="info">
            문서 {phase.documentCount}건을 {phase.fileName} 파일로 내보냈습니다.
          </Notice>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
      </section>

      <section aria-label={BUNDLE_IMPORT_TITLE} className="sys-section border-t border-line">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-m font-semibold text-text">{BUNDLE_IMPORT_TITLE}</h3>
            <p className="text-s mt-0.5 text-text-2">내보낸 묶음 파일을 불러와 항목과 겹침을 확인한 뒤 계정에 적용합니다.</p>
          </div>
          <div className="flex flex-none items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept=".json,.gz,application/json,application/gzip"
              aria-label="셋업 묶음 파일 선택"
              className="sr-only"
              onChange={(e) => onSelectFile(e.target.files?.[0] ?? null)}
            />
            <button type="button" className="btn flex-none" data-opens={detailOpenerKey({ kind: "bundle-import" })} onClick={() => fileInput.current?.click()}>
              {BUNDLE_IMPORT_TITLE}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
