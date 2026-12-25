import { useRef, useState } from "react";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { openSystemSettings } from "../system-settings/open";
import { SettingsGroup } from "../system-settings/SettingsGroup";
import { Notice } from "../ui/Notice";
import { dateStamp, downloadJson } from "./download";
import { type ImportRun, useImportRunStore } from "./importRun";
import { exportBundle } from "./transfer";
import { BUNDLE_IMPORT_TITLE, SUPPORTED_KIND_SPECS, type SupportedDocumentKind } from "./types";
import "../system-settings/data-tab.css";
import { object } from "../../lib/josa";

type ExportPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "exporting" }
  | { readonly kind: "exported"; readonly documentCount: number; readonly fileName: string; readonly counts: Readonly<Partial<Record<SupportedDocumentKind, number>>> };

const EXPORT_HEADLINE = "지금 셋업을 파일 하나로";
const EXPORT_HELP = "화면 상태와 테마도 함께 담습니다";
const IMPORT_HELP = "받아 둔 파일을 고르면 겹치는 항목을 먼저 보여 줍니다";

function importRunNotice(run: ImportRun) {
  switch (run.kind) {
    case "idle":
      return null;
    case "running":
      return (
        <Notice tone="info" action={{ label: "진행 보기", onClick: () => openSystemSettings({ kind: "bundle-import", file: run.file }) }}>
          {object(run.file.name)} 가져오는 중입니다.
        </Notice>
      );
    case "done":
      return (
        <Notice tone="info" action={{ label: "결과 보기", onClick: () => openSystemSettings({ kind: "bundle-import", file: run.file }) }}>
          {run.file.name} 가져오기를 마쳤습니다.
        </Notice>
      );
    case "failed":
      return (
        <Notice tone="danger" action={{ label: "다시 보기", onClick: () => openSystemSettings({ kind: "bundle-import", file: run.file }) }}>
          {run.file.name}: {run.message}
        </Notice>
      );
  }
}

export function SetupBundleSection() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<ExportPhase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const run = useImportRunStore((state) => state.run);
  const counts = phase.kind === "exported" ? phase.counts : null;

  const onExport = async () => {
    setError(null);
    setPhase({ kind: "exporting" });
    try {
      const exported = await exportBundle();
      const fileName = `vally-setup-${dateStamp()}.json`;
      downloadJson(exported.bundle, fileName);
      const counts = Object.fromEntries(Object.entries(exported.verification.summary).map(([kind, summary]) => [kind, summary.count]));
      setPhase({ kind: "exported", documentCount: exported.bundle.documents.length, fileName, counts });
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
    <div className="sys-groups" data-testid="setup-bundle-section">
      <SettingsGroup title="내보내기">
        <section aria-label="셋업 내보내기" className="data-section">
          <div className="data-pack">
            <div className="data-pack-text">
              <div className="data-pack-copy">
                {phase.kind === "exported" && <span className="data-pack-num">{phase.documentCount}건</span>}
                <b>{EXPORT_HEADLINE}</b>
                <small>{EXPORT_HELP}</small>
              </div>
              <button type="button" className="btn-primary" disabled={phase.kind === "exporting"} onClick={() => void onExport()}>
                {phase.kind === "exporting" ? "내보내는 중…" : "파일 받기"}
              </button>
            </div>
            <ul aria-label="담기는 종류" className="data-sheet">
              {SUPPORTED_KIND_SPECS.map((spec) => (
                <li key={spec.documentKind}>
                  <span>{spec.label}</span>
                  {counts !== null && <b>{counts[spec.documentKind] ?? 0}</b>}
                </li>
              ))}
            </ul>
          </div>
          {phase.kind === "exported" && (
            <Notice tone="info">
              문서 {phase.documentCount}건을 {phase.fileName} 파일로 내보냈습니다.
            </Notice>
          )}
          {error && <Notice tone="danger">{error}</Notice>}
        </section>
      </SettingsGroup>

      <SettingsGroup title="가져오기">
        <section aria-label={BUNDLE_IMPORT_TITLE} className="data-section">
          {importRunNotice(run)}
          <div className="data-row">
            <div className="data-row-text">
              <span>{IMPORT_HELP}</span>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".json,.gz,application/json,application/gzip"
              aria-label="셋업 묶음 파일 선택"
              className="sr-only"
              disabled={run.kind === "running"}
              onChange={(e) => onSelectFile(e.target.files?.[0] ?? null)}
            />
            <button type="button" className="btn" disabled={run.kind === "running"} data-opens={detailOpenerKey({ kind: "bundle-import" })} onClick={() => fileInput.current?.click()}>
              파일 고르기
            </button>
          </div>
        </section>
      </SettingsGroup>
    </div>
  );
}
