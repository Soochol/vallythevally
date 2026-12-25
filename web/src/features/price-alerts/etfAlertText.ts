import { object, subject } from "../../lib/josa";
import type { EtfAlertKind, EtfAlertRing } from "../../stores/etfAlerts";


const DID: Readonly<Record<EtfAlertKind, string>> = {
  added: "새로 담았습니다",
  removed: "모두 덜어냈습니다",
  "many-buying": "같은 날 담았습니다",
  "many-selling": "같은 날 덜어냈습니다",
};

export const RING_SUMMARY: Readonly<Record<EtfAlertKind, string>> = {
  added: "새로 담음",
  removed: "모두 덜어냄",
  "many-buying": "같은 날 담음",
  "many-selling": "같은 날 덜어냄",
};

export const fundsText = ({ fundName, fundCount }: EtfAlertRing): string => fundName ?? `ETF ${fundCount}개`;

export const ringSentence = (ring: EtfAlertRing): string => `${subject(fundsText(ring))} ${object(ring.name)} ${DID[ring.kind]}`;

export function ringDay(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}
