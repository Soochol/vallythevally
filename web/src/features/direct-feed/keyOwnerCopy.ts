import { OWNER_TAKEOVER_ACTION } from "../../vault-client/directFeedCopy";

export type OwnerChoiceId = "takeover" | "leave" | "keepOff";

export interface OwnerChoice {
  readonly id: OwnerChoiceId;
  readonly label: string;
  readonly effect: string;
}

export const OWNER_GROUP_LABEL = "키를 쓸 곳";

export const OWNER_CHOICES: readonly OwnerChoice[] = [
  { id: "takeover", label: OWNER_TAKEOVER_ACTION, effect: "지금 쓰는 곳에서는 이 키를 더 쓰지 않습니다" },
  { id: "leave", label: "지금은 그대로 두기", effect: "이 키는 꺼진 채 두고, 실시간은 중계로 받습니다" },
  { id: "keepOff", label: "이 기기에서는 쓰지 않기", effect: "설정에서 다시 켤 때까지 이 키는 쓰지 않습니다" },
];

export const OWNER_CHOICE_TEXTS: readonly string[] = [OWNER_GROUP_LABEL, ...OWNER_CHOICES.flatMap((choice) => [choice.label, choice.effect])];
