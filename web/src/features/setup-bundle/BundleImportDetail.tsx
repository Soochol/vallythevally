import { useEffect, useState, type ReactNode } from "react";
import { menuOfDetail } from "../../lib/settingsPlace";
import { openSystemSettings } from "../system-settings/open";
import { Notice } from "../ui/Notice";
import { TableHead } from "../ui/ColHead";
import { SettingsChoice } from "../system-settings/SettingsChoice";
import type { SegmentedOption } from "../ui/Segmented";
import { readBundleFile } from "./codec";
import { dateStamp, downloadJson } from "./download";
import { clearImportRun, currentImportRun, startImportRun, useImportRunStore } from "./importRun";
import { defaultOverlapPolicies, inspectImport } from "./transfer";
import {
  MARKET_VALUES_RECOMPUTED_MESSAGE,
  type ImportPreview,
  type ImportResult,
  type OverlapPolicies,
  type OverlapPolicy,
  type SupportedDocumentKind,
} from "./types";
import "../system-settings/data-tab.css";
import { object } from "../../lib/josa";

const POLICY_OPTIONS: readonly SegmentedOption<OverlapPolicy>[] = [
  { value: "skip", label: "건너뛰기" },
  { value: "overwrite", label: "덮어쓰기" },
];

const OVERWRITE_HINT = "덮어쓰기를 고른 항목만 지금 것을 바꿉니다";

type ImportPhase =
  | { readonly kind: "inspecting" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "preview"; readonly preview: ImportPreview }
  | { readonly kind: "importing"; readonly preview: ImportPreview }
  | { readonly kind: "done"; readonly result: ImportResult };

const leave = () => {
  clearImportRun();
  openSystemSettings(menuOfDetail["bundle-import"]);
};

const ownsRun = (file: File): boolean => {
  const run = currentImportRun();
  return run.kind !== "idle" && run.file === file;
};

const sumOf = (numbers: readonly number[]): number => numbers.reduce((total, value) => total + value, 0);

function ImportFoot({ hint, children }: { hint?: string; children: ReactNode }) {
  return (
    <div className="data-import-foot">
      {hint !== undefined && <span className="data-import-hint">{hint}</span>}
      {children}
    </div>
  );
}

export function BundleImportDetail({ file }: { file: File }) {
  const fileName = file.name;
  const run = useImportRunStore((state) => state.run);
  const owned = run.kind !== "idle" && run.file === file ? run : null;
  const [inspected, setInspected] = useState<ImportPhase>({ kind: "inspecting" });
  const [policies, setPolicies] = useState<OverlapPolicies>(() => (owned !== null && owned.kind !== "done" ? owned.policies : defaultOverlapPolicies()));

  useEffect(() => {
    if (ownsRun(file)) return;
    let current = true;
    setInspected({ kind: "inspecting" });
    void (async () => {
      try {
        const preview = await inspectImport(await readBundleFile(file));
        if (!current) return;
        setPolicies(defaultOverlapPolicies());
        setInspected({ kind: "preview", preview });
      } catch (e) {
        if (current) setInspected({ kind: "failed", message: e instanceof Error ? e.message : "묶음 파일을 읽지 못했습니다" });
      }
    })();
    return () => {
      current = false;
    };
  }, [file]);

  useEffect(
    () => () => {
      const left = currentImportRun();
      if (left.kind === "done" && left.file === file) clearImportRun();
    },
    [file],
  );

  const phase: ImportPhase =
    owned === null ? inspected : owned.kind === "running" ? { kind: "importing", preview: owned.preview } : owned.kind === "done" ? { kind: "done", result: owned.result } : { kind: "preview", preview: owned.preview };
  const error = owned?.kind === "failed" ? owned.message : null;
  const shownPolicies = owned?.kind === "running" ? owned.policies : policies;

  const onPolicyChange = (kind: SupportedDocumentKind, next: OverlapPolicy) => {
    setPolicies((prev) => ({ ...prev, [kind]: next }));
  };

  const onConfirmImport = () => {
    if (phase.kind === "preview") startImportRun(file, phase.preview, policies);
  };

  const hasWritableKinds = phase.kind === "preview" && phase.preview.kinds.length > 0;
  const totalWritten = phase.kind === "done" ? sumOf(phase.result.outcomes.map((row) => row.written)) : 0;

  return (
    <div className="data-import" data-testid="setup-bundle-import">
      <div className="data-import-main">
        {phase.kind === "inspecting" && <p role="status" className="data-import-meta">{object(fileName)} 확인하는 중…</p>}
        {phase.kind === "failed" && <Notice tone="danger">{phase.message}</Notice>}
        {error !== null && <Notice tone="danger">{error}</Notice>}
        {(phase.kind === "preview" || phase.kind === "importing") && (
          <div className="data-import-preview" data-testid="setup-bundle-preview">
            <p className="data-import-meta">
              <span className="data-import-file">{fileName}</span> · 문서 {sumOf(phase.preview.kinds.map((item) => item.incomingCount))}건, 겹치는 항목 {sumOf(phase.preview.kinds.map((item) => item.overlapCount))}건
            </p>

            {phase.preview.kinds.length > 0 ? (
              <table className="data-import-table">
                <TableHead data-surface="page">
                  <tr>
                    <th>종류</th>
                    <th className="data-import-num">묶음</th>
                    <th className="data-import-num">겹침</th>
                    <th className="data-import-end">겹치면</th>
                  </tr>
                </TableHead>
                <tbody>
                  {phase.preview.kinds.map((item) => (
                    <tr key={item.documentKind} data-bundle-kind={item.documentKind}>
                      <td>{item.label}</td>
                      <td className="data-import-num">{item.incomingCount}</td>
                      <td className="data-import-num" data-zero={item.overlapCount === 0 ? "" : undefined}>{item.overlapCount}</td>
                      <td className="data-import-end">
                        {item.overlapCount > 0 ? (
                          <SettingsChoice
                            label={`${item.label} 겹치는 항목 처리`}
                            options={POLICY_OPTIONS}
                            value={shownPolicies[item.documentKind]}
                            disabled={phase.kind === "importing"}
                            onChange={(next) => onPolicyChange(item.documentKind, next)}
                          />
                        ) : (
                          <span data-zero="">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="data-import-meta">이 화면에서 가져올 수 있는 문서가 없습니다.</p>
            )}

            {phase.preview.strippedJournalMarketFields > 0 && (
              <Notice tone="info">
                <span data-testid="setup-bundle-journal-recompute">
                  진입 맥락의 시세·체결 원문 항목 {phase.preview.strippedJournalMarketFields}개를 제외했습니다. {MARKET_VALUES_RECOMPUTED_MESSAGE}.
                </span>
              </Notice>
            )}

            {phase.preview.desktopOnly.length > 0 && (
              <Notice tone="warning">
                <span data-testid="setup-bundle-desktop-only">
                  {phase.preview.desktopOnly.map((g) => `${g.label}(${g.count}건)`).join(", ")}: {phase.preview.desktopOnly[0]!.message}
                </span>
              </Notice>
            )}

            {phase.preview.unimported.length > 0 && (
              <section aria-label="가져오지 않은 항목" className="data-import-box">
                <h3>가져오지 않은 항목</h3>
                <ul>
                  {phase.preview.unimported.map((entry) => (
                    <li key={`${entry.label}-${entry.reason}`}>
                      {entry.label} ({entry.count}건) · {entry.reason}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {phase.kind === "done" && (
          <div className="data-import-preview" data-testid="setup-bundle-result">
            <p className="data-import-meta">
              가져오기 결과 · <span className="data-import-file">{fileName}</span>
            </p>
            {phase.result.outcomes.length > 0 && (
              <table className="data-import-table">
                <TableHead data-surface="page">
                  <tr>
                    <th>종류</th>
                    <th className="data-import-num">쓴 수</th>
                    <th className="data-import-num">건너뛴 수</th>
                    <th className="data-import-end">실패 수</th>
                  </tr>
                </TableHead>
                <tbody>
                  {phase.result.outcomes.map((row) => (
                    <tr key={row.documentKind} data-result-kind={row.documentKind}>
                      <td>{row.label}</td>
                      <td className="data-import-num">{row.written}</td>
                      <td className="data-import-num" data-zero={row.skipped === 0 ? "" : undefined}>{row.skipped}</td>
                      <td className="data-import-end" data-failed={row.failed > 0 ? "" : undefined} data-zero={row.failed === 0 ? "" : undefined}>{row.failed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {phase.result.failures.length > 0 && (
              <Notice tone="danger">
                실패 {phase.result.failures.length}건: {phase.result.failures.map((f) => `${f.documentKind}/${f.id} (${f.reason})`).join(", ")}
              </Notice>
            )}

            {phase.result.strippedJournalMarketFields > 0 && (
              <Notice tone="info">
                진입 맥락의 시세·체결 원문 항목을 제외하고 저장했습니다. {MARKET_VALUES_RECOMPUTED_MESSAGE}.
              </Notice>
            )}

            {phase.result.desktopOnly.length > 0 && (
              <Notice tone="warning">
                {phase.result.desktopOnly.map((g) => `${g.label}(${g.count}건)`).join(", ")}: {phase.result.desktopOnly[0]!.message}
              </Notice>
            )}

            {phase.result.unimported.length > 0 && (
              <p className="data-import-meta">가져오지 않은 항목: {phase.result.unimported.map((entry) => `${entry.label}(${entry.count}건)`).join(", ")}</p>
            )}

            {totalWritten > 0 && (
              <Notice tone="info" action={{ label: "새로 고침", onClick: () => window.location.reload() }}>
                가져온 셋업을 화면에 반영하려면 새로 고침하세요.
              </Notice>
            )}
          </div>
        )}
      </div>

      {phase.kind === "failed" && (
        <ImportFoot>
          <button type="button" className="btn" onClick={leave}>닫기</button>
        </ImportFoot>
      )}
      {(phase.kind === "preview" || phase.kind === "importing") && (
        <ImportFoot hint={OVERWRITE_HINT}>
          <button type="button" className="btn" disabled={phase.kind === "importing"} onClick={leave}>취소</button>
          <button type="button" className="btn-primary" disabled={phase.kind === "importing" || !hasWritableKinds} onClick={onConfirmImport}>
            {phase.kind === "importing" ? "가져오는 중…" : "가져오기"}
          </button>
        </ImportFoot>
      )}
      {phase.kind === "done" && (
        <ImportFoot>
          <button type="button" className="btn" onClick={() => downloadJson(phase.result.verification, `vally-setup-verify-${dateStamp()}.json`)}>
            대조 JSON 내려받기
          </button>
          <button type="button" className="btn-primary" onClick={leave}>닫기</button>
        </ImportFoot>
      )}
    </div>
  );
}
