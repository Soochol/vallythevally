export const NO_NICKNAME_TEXT = "닉네임 없음";

export interface NicknameView {
  readonly display: string;
  readonly actionLabel: "정하기" | "바꾸기";
  readonly initialDraft: string;
}

export function nicknameView(chosenNickname: string | null): NicknameView {
  return chosenNickname === null
    ? { display: NO_NICKNAME_TEXT, actionLabel: "정하기", initialDraft: "" }
    : { display: chosenNickname, actionLabel: "바꾸기", initialDraft: chosenNickname };
}
