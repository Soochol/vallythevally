import { useRef, useState } from "react";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { Notice } from "../ui/Notice";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { readBundleFile } from "./codec";
import { defaultOverlapPolicies, executeImport, exportBundle, inspectImport } from "./transfer";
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

type SectionPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "exporting" }
  | { readonly kind: "exported"; readonly documentCount: number; readonly fileName: string }
  | { readonly kind: "inspecting"; readonly fileName: string }
  | { readonly kind: "preview"; readonly fileName: string; readonly preview: ImportPreview }
  | { readonly kind: "importing"; readonly fileName: string; readonly preview: ImportPreview }
  | { readonly kind: "done"; readonly fileName: string; readonly result: ImportResult };

function downloadJson(data: unknown, fileName: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function dateStamp(): string {
  const kst = new Date(serverNow(useServerClock.getState().serverTimeOrigin) + KST_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${kst.getUTCFullYear()}${pad(kst.getUTCMonth() + 1)}${pad(kst.getUTCDate())}-${pad(kst.getUTCHours())}${pad(kst.getUTCMinutes())}${pad(kst.getUTCSeconds())}`;
}

export function SetupBundleSection() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<SectionPhase>({ kind: "idle" });
  const [policies, setPolicies] = useState<OverlapPolicies>(defaultOverlapPolicies);
  const [error, setError] = useState<string | null>(null);

  const busy = phase.kind === "exporting" || phase.kind === "inspecting" || phase.kind === "importing";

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

  const onSelectFile = async (file: File | null) => {
    if (file === null) return;
    setError(null);
    setPhase({ kind: "inspecting", fileName: file.name });
    try {
      const parsed = await readBundleFile(file);
      const preview = await inspectImport(parsed);
      setPolicies(defaultOverlapPolicies());
      setPhase({ kind: "preview", fileName: file.name, preview });
    } catch (e) {
      setError(e instanceof Error ? e.message : "묶음 파일을 읽지 못했습니다");
      setPhase({ kind: "idle" });
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const onPolicyChange = (kind: SupportedDocumentKind, next: OverlapPolicy) => {
    setPolicies((prev) => ({ ...prev, [kind]: next }));
  };

  const onConfirmImport = async () => {
    if (phase.kind !== "preview") return;
    setError(null);
    const { fileName, preview } = phase;
    setPhase({ kind: "importing", fileName, preview });
    try {
      const result = await executeImport(preview, policies);
      setPhase({ kind: "done", fileName, result });
    } catch (e) {
      setError(e instanceof Error ? e.message : "셋업을 가져오지 못했습니다");
      setPhase({ kind: "preview", fileName, preview });
    }
  };

  const onReset = () => {
    setError(null);
    setPhase({ kind: "idle" });
  };

  const hasWritableKinds = phase.kind === "preview" && phase.preview.kinds.length > 0;
  const totalWritten = phase.kind === "done" ? phase.result.outcomes.reduce((acc, row) => acc + row.written, 0) : 0;

  return (
    <div className="sys-stack" data-testid="setup-bundle-section">
      <section aria-label="셋업 내보내기" className="sys-section">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-m font-semibold text-text">셋업 내보내기</h3>
            <p className="text-s mt-0.5 text-text-2">관심종목·조건식·레이아웃·그리기·화면 상태·히트맵 테마·전략·유사 패턴·매매 복기 메모를 JSON 묶음으로 내려받습니다.</p>
          </div>
          <button type="button" className="btn flex-none" disabled={busy} onClick={() => void onExport()}>
            {phase.kind === "exporting" ? "내보내는 중…" : "셋업 내보내기"}
          </button>
        </div>
        {phase.kind === "exported" && (
          <Notice tone="info">
            문서 {phase.documentCount}건을 {phase.fileName} 파일로 내보냈습니다.
          </Notice>
        )}
      </section>

      <section aria-label="셋업 가져오기" className="sys-section border-t border-line">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-m font-semibold text-text">셋업 가져오기</h3>
            <p className="text-s mt-0.5 text-text-2">내보낸 묶음 파일을 불러와 항목과 겹침을 확인한 뒤 계정에 적용합니다.</p>
          </div>
          <div className="flex flex-none items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept=".json,.gz,application/json,application/gzip"
              aria-label="셋업 묶음 파일 선택"
              className="sr-only"
              disabled={busy}
              onChange={(e) => void onSelectFile(e.target.files?.[0] ?? null)}
            />
            <button type="button" className="btn flex-none" disabled={busy} onClick={() => fileInput.current?.click()}>
              {phase.kind === "inspecting" ? "확인하는 중…" : "셋업 가져오기"}
            </button>
          </div>
        </div>

        {error && <Notice tone="danger">{error}</Notice>}

        {(phase.kind === "preview" || phase.kind === "importing") && (
          <div className="sys-card rounded-m border border-line bg-surface" data-testid="setup-bundle-preview">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-m font-semibold text-text">가져오기 미리보기 · {phase.fileName}</strong>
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
              <section aria-label="가져오지 않은 항목" className="rounded-s border border-line bg-bg p-3">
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
              <button type="button" className="btn" disabled={phase.kind === "importing"} onClick={onReset}>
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
          <div className="sys-card rounded-m border border-line bg-surface" data-testid="setup-bundle-result">
            <strong className="text-m font-semibold text-text">가져오기 결과 · {phase.fileName}</strong>
            {phase.result.outcomes.length > 0 && (
              <table className="w-full text-left text-s font-num">
                <thead>
                  <tr className="border-b border-line text-text-2">
                    <th className="py-1.5 pr-3 font-medium">종류</th>
                    <th className="py-1.5 pr-3 font-medium text-right">쓴 수</th>
                    <th className="py-1.5 pr-3 font-medium text-right">건너뛴 수</th>
                    <th className="py-1.5 font-medium text-right">실패 수</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {phase.result.outcomes.map((row) => (
                    <tr key={row.documentKind} data-result-kind={row.documentKind}>
                      <td className="py-1.5 pr-3 text-text">{row.label}</td>
                      <td className="py-1.5 pr-3 text-right text-text">{row.written}</td>
                      <td className="py-1.5 pr-3 text-right text-text-2">{row.skipped}</td>
                      <td className={row.failed > 0 ? "py-1.5 text-right text-danger" : "py-1.5 text-right text-text-2"}>{row.failed}</td>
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
              <button type="button" className="btn" onClick={onReset}>
                닫기
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
