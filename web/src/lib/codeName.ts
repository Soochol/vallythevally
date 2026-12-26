const NAME_START = "A-Za-z_ㄱ-ㅣ가-힣\\u1100-\\u1112\\u1161-\\u1175\\u11a8-\\u11c2";

export const NAME_CHAR = `${NAME_START}0-9`;
export const NAME_PATTERN = `[${NAME_START}][${NAME_CHAR}]*`;
