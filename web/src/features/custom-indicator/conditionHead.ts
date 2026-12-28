import type { BaseCopy } from "../../stores/conditionLink";
import { openLoginPrompt } from "../../stores/visitorGate";
import type { BaseConditionCode } from "./useBaseConditionCode";
import type { PanelState } from "./panelState";

export interface HeadStatus {
  readonly text: string;
  readonly action: { readonly label: string; readonly name: string; run(): void } | null;
}

export interface ConditionFacts {
  readonly panel: PanelState;
  readonly base: BaseCopy | null;
  readonly code: BaseConditionCode;
  readonly visitor: boolean;
}

const said = (text: string): HeadStatus => ({ text, action: null });

export function conditionStatus({ panel, base, code, visitor }: ConditionFacts): HeadStatus | null {
  if (panel.stage !== "original") return null;
  if (code.failure !== null) return { text: `조건 코드를 받지 못했습니다. ${code.failure}`, action: { label: "다시 시도", name: "조건 코드 다시 받기", run: code.retry } };
  if (code.loading) return said("조건 코드를 받는 중");
  if (visitor) return { text: "고치려면 로그인해 주세요", action: { label: "로그인", name: "로그인", run: openLoginPrompt } };
  if (panel.source !== panel.compiled.source) return said("아직 끝나지 않은 코드입니다. 조건은 그대로 두고 찾습니다");
  return said(base ? `고치면 복사본이 생기고, 이 조건식의 ${base.number}번 조건만 복사본으로 바뀝니다` : "조건식에 이 조건이 없어, 고치면 내 지표에만 저장합니다");
}
