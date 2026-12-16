import { create } from "zustand";
import { executeImport } from "./transfer";
import type { ImportPreview, ImportResult, OverlapPolicies } from "./types";

export type ImportRun =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly file: File; readonly preview: ImportPreview; readonly policies: OverlapPolicies }
  | { readonly kind: "done"; readonly file: File; readonly result: ImportResult }
  | { readonly kind: "failed"; readonly file: File; readonly preview: ImportPreview; readonly policies: OverlapPolicies; readonly message: string };

export const useImportRunStore = create<{ readonly run: ImportRun }>(() => ({ run: { kind: "idle" } }));

const IDLE: ImportRun = { kind: "idle" };

const setRun = (run: ImportRun): void => useImportRunStore.setState({ run });

export const currentImportRun = (): ImportRun => useImportRunStore.getState().run;

export function clearImportRun(): void {
  if (currentImportRun().kind !== "running") setRun(IDLE);
}

export function startImportRun(file: File, preview: ImportPreview, policies: OverlapPolicies): void {
  if (currentImportRun().kind === "running") return;
  setRun({ kind: "running", file, preview, policies });
  void executeImport(preview, policies).then(
    (result) => setRun({ kind: "done", file, result }),
    (error: unknown) => setRun({ kind: "failed", file, preview, policies, message: error instanceof Error ? error.message : "셋업을 가져오지 못했습니다" }),
  );
}
