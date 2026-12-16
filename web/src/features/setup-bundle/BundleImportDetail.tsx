import { useEffect, useState } from "react";
import { menuOfDetail } from "../../lib/settingsPlace";
import { openSystemSettings } from "../system-settings/open";
import { Notice } from "../ui/Notice";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { TableHead } from "../ui/ColHead";
import { readBundleFile } from "./codec";
import { dateStamp, downloadJson } from "./download";
import { defaultOverlapPolicies, executeImport, inspectImport } from "./transfer";
import {
  MARKET_VALUES_RECOMPUTED_MESSAGE,
  type ImportPreview,
  type ImportResult,
  type OverlapPolicies,
  type OverlapPolicy,
  type SupportedDocumentKind,
} from "./types";

const POLICY_OPTIONS: readonly SegmentedOption<OverlapPolicy>[] = [
  { value: "skip", label: "건너뛰기" },
  { value: "overwrite", label: "덮어쓰기" },
];

type ImportPhase =
  | { readonly kind: "inspecting" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "preview"; readonly preview: ImportPreview }
  | { readonly kind: "importing"; readonly preview: ImportPreview }
  | { readonly kind: "done"; readonly result: ImportResult };

const leave = () => openSystemSettings(menuOfDetail["bundle-import"]);

export function BundleImportDetail({ file }: { file: File }) {
  const fileName = file.name;
  const [phase, setPhase] = useState<ImportPhase>({ kind: "inspecting" });
  const [policies, setPolicies] = useState<OverlapPolicies>(defaultOverlapPolicies);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setPhase({ kind: "inspecting" });
    setError(null);
    void (async () => {
      try {
        const preview = await inspectImport(await readBundleFile(file));
        if (!current) return;
        setPolicies(defaultOverlapPolicies());
        setPhase({ kind: "preview", preview });
      } catch (e) {
        if (current) setPhase({ kind: "failed", message: e instanceof Error ? e.message : "묶음 파일을 읽지 못했습니다" });
      }
    })();
    return () => {
      current = false;
    };
  }, [file]);

  const onPolicyChange = (kind: SupportedDocumentKind, next: OverlapPolicy) => {
    setPolicies((prev) => ({ ...prev, [kind]: next }));
  };

  const onConfirmImport = async () => {
    if (phase.kind !== "preview") return;
    setError(null);
    const { preview } = phase;
    setPhase({ kind: "importing", preview });
    try {
      setPhase({ kind: "done", result: await executeImport(preview, policies) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "셋업을 가져오지 못했습니다");
      setPhase({ kind: "preview", preview });
    }
  };

  const hasWritableKinds = phase.kind === "preview" && phase.preview.kinds.length > 0;
  const totalWritten = phase.kind === "done" ? phase.result.outcomes.reduce((acc, row) => acc + row.written, 0) : 0;

  return (
    <div className="sys-stack" data-testid="setup-bundle-import">
      {phase.kind === "inspecting" && <p role="status" className="text-s text-text-2">{fileName}을 확인하는 중…</p>}
      {phase.kind === "failed" && (
        <>
          <Notice tone="danger">{phase.message}</Notice>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn" onClick={leave}>
              닫기
            </button>
          </div>
        </>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      {(phase.kind === "preview" || phase.kind === "importing") && (
        <div className="sys-card sys-flat" data-testid="setup-bundle-preview">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-m font-semibold text-text">가져오기 미리보기 · {fileName}</strong>
          </div>

          {phase.preview.kinds.length > 0 ? (
            <div className="flex flex-col divide-y divide-line border-t border-b border-line">
              {phase.preview.kinds.map((item) => (
                <div key={item.documentKind} className="flex flex-wrap items-center justify-between gap-3 py-2" data-bundle-kind={item.documentKind}>
                  <div className="min-w-0 flex-1">
                    <div className="text-m font-medium text-text">{item.label}</div>
                    <div className="text-s text-text-2 font-num">
                      묶음 {item.incomingCount}건 · 겹치는 항목 {item.overlapCount}건
                    </div>
                  </div>
                  {item.overlapCount > 0 && (
                    <Segmented
                      label={`${item.label} 겹치는 항목 처리`}
                      size="sm"
                      options={POLICY_OPTIONS}
                      value={policies[item.documentKind]}
                      disabled={phase.kind === "importing"}
                      onChange={(next) => onPolicyChange(item.documentKind, next)}
                    />
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-s text-text-2">이 화면에서 가져올 수 있는 문서가 없습니다.</p>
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
            <section aria-label="가져오지 않은 항목" className="rounded-s bg-bg p-3">
              <div className="text-s font-semibold text-text">가져오지 않은 항목</div>
              <ul className="mt-1 flex flex-col gap-1 text-s text-text-2">
                {phase.preview.unimported.map((entry) => (
                  <li key={`${entry.label}-${entry.reason}`}>
                    {entry.label} ({entry.count}건) · {entry.reason}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn" disabled={phase.kind === "importing"} onClick={leave}>
              취소
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={phase.kind === "importing" || !hasWritableKinds}
              onClick={() => void onConfirmImport()}
            >
              {phase.kind === "importing" ? "가져오는 중…" : "가져오기 실행"}
            </button>
          </div>
        </div>
      )}

      {phase.kind === "done" && (
        <div className="sys-card sys-flat" data-testid="setup-bundle-result">
          <strong className="text-m font-semibold text-text">가져오기 결과 · {fileName}</strong>
          {phase.result.outcomes.length > 0 && (
            <table className="w-full text-left text-s font-num">
              <TableHead data-surface="page">
                <tr>
                  <th className="pr-3">종류</th>
                  <th className="pr-3 text-right">쓴 수</th>
                  <th className="pr-3 text-right">건너뛴 수</th>
                  <th className="text-right">실패 수</th>
                </tr>
              </TableHead>
              <tbody className="divide-y divide-line">
                {phase.result.outcomes.map((row) => (
                  <tr key={row.documentKind} data-result-kind={row.documentKind}>
                    <td className="py-1 pr-3 text-text">{row.label}</td>
                    <td className="py-1 pr-3 text-right text-text">{row.written}</td>
                    <td className="py-1 pr-3 text-right text-text-2">{row.skipped}</td>
                    <td className={row.failed > 0 ? "py-1 text-right text-danger" : "py-1 text-right text-text-2"}>{row.failed}</td>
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
            <div className="text-s text-text-2">
              가져오지 않은 항목: {phase.result.unimported.map((entry) => `${entry.label}(${entry.count}건)`).join(", ")}
            </div>
          )}

          {totalWritten > 0 && (
            <Notice tone="info" action={{ label: "새로 고침", onClick: () => window.location.reload() }}>
              가져온 셋업을 화면에 반영하려면 새로 고침하세요.
            </Notice>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => downloadJson(phase.result.verification, `vally-setup-verify-${dateStamp()}.json`)}
            >
              대조 JSON 내려받기
            </button>
            <button type="button" className="btn" onClick={leave}>
              닫기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
