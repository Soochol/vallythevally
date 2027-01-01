import type { SystemSettings } from "../../api/generated/SystemSettings";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { APP_VERSION } from "../../lib/appVersion";
import { useSystemSettings } from "../../session/system";
import { Attribution } from "../status/attribution";
import { ErrorState, Skeleton } from "../overlay/State";
import { SettingsGroup, SettingsGroupTail } from "./SettingsGroup";
import { targetName } from "./targetText";
import type { SystemMenuId } from "../../lib/settingsMenus";

type Entry = readonly [label: string, value: string, code?: true];
type EntryGroup = readonly [title: string, entries: readonly Entry[]];

const onOff = (on: boolean) => (on ? "켜짐" : "꺼짐");

const ENTRY_GROUPS: Record<"general" | "data" | "about", (s: SystemSettings) => readonly EntryGroup[]> = {
  general: (s) => [
    ["서버", [
      ["서버 주소", s.bind, true],
      ["로그 수준", s.logFilter, true],
      ["접속 대상", targetName(s.kiwoomTarget, false)],
      ["켤 때 조건검색 갱신", onOff(s.screenerUpdateOnStart)],
    ]],
  ],
  data: (s) => [
    ["데이터베이스", [
      ["차트", s.dbPath, true],
      ["조건검색", s.screenerDbPath, true],
      ["재무", s.financialDbPath, true],
    ]],
    ["폴더와 파일", [
      ["호가 자료 폴더", s.hogaDataDir ?? "미설정", s.hogaDataDir !== null ? true : undefined],
      ["공용 자료 폴더", s.sharedDataDir ?? "미설정", s.sharedDataDir !== null ? true : undefined],
      ["토큰 파일", s.tokenPath, true],
      ["키 파일", s.keyPath, true],
      ["잠금 파일", s.lockPath, true],
      ["화면 파일 폴더", s.staticDir, true],
    ]],
  ],
  about: (s) => [
    ["서버", [
      ["화면 버전", APP_VERSION, true],
      ["서버 버전", s.serverVersion, true],
      ["접속 대상", targetName(s.kiwoomTarget, false)],
    ]],
  ],
};

function ReadOnlyMenuBody({ menu }: { menu: Extract<SystemMenuId, "general" | "data" | "about"> }) {
  const settings = useSystemSettings();
  if (settings.isPending) return <Skeleton label="설정을 불러오는 중입니다" />;
  if (settings.isError) return <ErrorState message="설정을 불러오지 못했습니다" retry={() => void settings.refetch()} />;
  return (
    <section aria-label={MENU_TITLE[menu]} className="sys-groups">
      {ENTRY_GROUPS[menu](settings.data).map(([title, entries]) => (
        <SettingsGroup key={title} title={title} meta={<small>읽기 전용</small>}>
          <dl className="sys-facts">
            {entries.map(([label, value, code]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={code ? "font-mono" : undefined}>{value}</dd>
              </div>
            ))}
          </dl>
        </SettingsGroup>
      ))}
      <SettingsGroupTail>
        <p className="sys-group-note">바꾸려면 서버의 .env 설정을 고치고 서버를 다시 켭니다</p>
        {menu === "about" && <p className="sys-group-note"><Attribution text="Charts by TradingView" className="underline" /></p>}
      </SettingsGroupTail>
    </section>
  );
}

export function ReadOnlyMenuContent({ menu }: { menu: Extract<SystemMenuId, "general" | "data" | "about"> }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (!desktop) return null;
  return <ReadOnlyMenuBody menu={menu} />;
}

const MENU_TITLE = { general: "일반 설정", data: "데이터 저장소", about: "서버 정보" } as const;
