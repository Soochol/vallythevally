import type { OrderDiagnosticRequest } from "../../api/generated/contract/OrderDiagnosticRequest";
import type { OrderAudit } from "./orderAudit";
import { REPORT_RETRY_FIRST_MS } from "./orderBudget";

export const DIAGNOSIS_ATTEMPTS = 3;

export interface DiagnosisDeps {
  readonly audit: Pick<OrderAudit, "diagnostic">;
  readonly setTimer: (run: () => void, ms: number) => unknown;
}

export function sendDiagnosis(deps: DiagnosisDeps, request: OrderDiagnosticRequest, attempt = 1): void {
  void deps.audit.diagnostic(request).then((delivered) => {
    if (!delivered && attempt < DIAGNOSIS_ATTEMPTS) deps.setTimer(() => sendDiagnosis(deps, request, attempt + 1), REPORT_RETRY_FIRST_MS * attempt);
  });
}
