import type { AccountProvider } from "../../api/generated/AccountProvider";
import type { SessionProfile } from "../../public-mode/session";
import { PROVIDER_NAME } from "./provider";

export const NO_NICKNAME_TEXT = "이름 없음";

interface Props {
  provider: AccountProvider;
  profile: SessionProfile | null;
}

export function MyInfoSection({ provider, profile }: Props) {
  return (
    <section aria-label="내 정보" className="flex flex-col gap-3 rounded-m border border-line bg-surface p-4">
      <h3 className="text-m font-semibold">내 정보</h3>
      <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-3 text-m max-md:grid-cols-1 max-md:gap-y-1">
        {profile !== null && (
          <>
            <dt className="text-text-2">닉네임</dt>
            <dd className="min-w-0 break-words max-md:mb-2">{profile.nickname ?? NO_NICKNAME_TEXT}</dd>
            {profile.email !== null && (
              <>
                <dt className="text-text-2">이메일</dt>
                <dd className="min-w-0 break-all max-md:mb-2">{profile.email}</dd>
              </>
            )}
          </>
        )}
        <dt className="text-text-2">로그인 제공자</dt>
        <dd className="max-md:mb-2">{PROVIDER_NAME[provider]}</dd>
      </dl>
    </section>
  );
}
