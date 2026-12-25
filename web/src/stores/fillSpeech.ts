import type { OrderSide } from "../api/generated/OrderSide";
import { SIDE_LABEL } from "../lib/orderSide";

export const FILL_GATHER_MS = 250;
export const FILL_REPEAT_QUIET_MS = 5_000;
export const MAX_FILL_SENTENCES = 3;

export interface FillDetail {
  readonly orderNo: string;
  readonly side: OrderSide;
  readonly name: string | null;
}

export interface FillSpeechDeps {
  readonly speak: (sentence: string) => void;
  readonly playBase: () => void;
  readonly now?: () => number;
}

export interface FillSpeech {
  begin(): void;
  note(detail: FillDetail): void;
}

const withName = (name: string | null, sentence: string): string => (name === null || name === "" ? sentence : `${name} ${sentence}`);

export const acceptedSentence = (name: string | null, side: OrderSide): string => withName(name, `${SIDE_LABEL[side]} 주문이 접수되었습니다`);
export const filledSentence = (name: string | null, side: OrderSide): string => withName(name, `${SIDE_LABEL[side]} 주문이 체결되었습니다`);

export function createFillSpeech({ speak, playBase, now = Date.now }: FillSpeechDeps): FillSpeech {
  const spokenAt = new Map<string, number>();
  let gathered: Map<string, FillDetail> | null = null;

  const flush = (): void => {
    const details = [...(gathered?.values() ?? [])];
    gathered = null;
    if (details.length === 0) {
      playBase();
      return;
    }
    const at = now();
    for (const [orderNo, spoken] of spokenAt) {
      if (at - spoken >= FILL_REPEAT_QUIET_MS) spokenAt.delete(orderNo);
    }
    const fresh = details.filter((detail) => !spokenAt.has(detail.orderNo));
    if (fresh.length === 0) return;
    for (const detail of fresh) spokenAt.set(detail.orderNo, at);
    const sentences = [...new Set(fresh.map((detail) => filledSentence(detail.name, detail.side)))];
    speak(sentences.slice(-MAX_FILL_SENTENCES).join(". "));
  };

  return {
    begin(): void {
      if (gathered !== null) return;
      gathered = new Map();
      setTimeout(flush, FILL_GATHER_MS);
    },
    note(detail: FillDetail): void {
      gathered?.set(detail.orderNo, detail);
    },
  };
}
