import type { SystemSettings } from "../../api/generated/SystemSettings";

type Target = SystemSettings["kiwoomTarget"];

export const BROKER_SERVER_NAME = "증권사 서버";
export const BROKER_MOCK_SERVER_NAME = "증권사 모의투자 서버";
export const LOCAL_SERVER_NAME = "로컬 시험 서버";

export const targetName = (target: Target, mock: boolean): string => {
  if (target.kind === "kiwoom") return mock ? BROKER_MOCK_SERVER_NAME : BROKER_SERVER_NAME;
  return target.host ? `${LOCAL_SERVER_NAME} · ${target.host}` : LOCAL_SERVER_NAME;
};

export const targetText = (target: Target | undefined, mock: boolean): string => (target ? `${targetName(target, mock)} (고정)` : "—");
