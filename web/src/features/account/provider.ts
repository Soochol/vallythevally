import type { AccountProvider } from "../../api/accountTypes";

export const PROVIDER_NAME: Record<AccountProvider, string> = { google: "Google", naver: "네이버", email: "이메일" };
export const shortAccountId = (id: string) => id.slice(0, 8);
