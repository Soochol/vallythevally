import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { ReleaseNote } from "../../api/releaseNotes";
import { APP_VERSION } from "../../lib/appVersion";
import { formatKstMinute } from "../../lib/time";
import { isDesktopApp, readShellInfo } from "../../shell";
import { useNewBuildStore } from "../../stores/newBuild";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useInboxEnabled } from "../alert-center/useReceivedAlerts";
import { ErrorState, Skeleton } from "../overlay/State";
import { Switch } from "../ui/Switch";
import { ReleaseGroups } from "../whats-new/ReleaseItems";
import { releaseSummary } from "../whats-new/releaseModel";
import { useMarkReleases, useReleaseNotes } from "../whats-new/useReleaseNotes";
import { SettingsGroup } from "./SettingsGroup";
import "./screen-tab.css";
import "../whats-new/whats-new.css";

export function VersionMark({ valueId }: { readonly valueId: string }) {
  const newBuild = useNewBuildStore((s) => s.version !== null);
  return <span id={valueId} aria-hidden="true" className="sys-nav-value num">{newBuild ? "새 버전" : APP_VERSION}</span>;
}

function VersionGroup() {
  const newBuild = useNewBuildStore((s) => s.version);
  const app = useQuery({ queryKey: ["shell-info"], queryFn: () => readShellInfo(), enabled: isDesktopApp(), staleTime: Infinity }).data;
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(APP_VERSION).then(() => setCopied(true), () => undefined);
  return (
    <SettingsGroup title="버전">
      <div className="release-version">
        <strong className="num">{APP_VERSION}</strong>
        <span>{newBuild === null ? "최신입니다" : `${newBuild} 버전이 나왔습니다`}</span>
        {newBuild !== null && <button type="button" className="btn btn-sm" onClick={() => location.reload()}>새로 고침</button>}
        <button type="button" className="btn btn-sm" onClick={copy}>{copied ? "복사했습니다" : "복사"}</button>
      </div>
      {app?.version && <p className="sys-group-note">PC 앱 <span className="num">{app.version}</span></p>}
      <p className="sys-group-note">오류를 신고하면 이 버전이 함께 갑니다</p>
    </SettingsGroup>
  );
}

function NewsGroup() {
  const on = useUiStore((s) => s.prefs.releaseNews);
  const setOn = useUiStore((s) => s.setReleaseNews);
  return (
    <SettingsGroup title="업데이트 알림">
      <section aria-label="큰 업데이트 표시" className="sys-screen-row">
        <div className="sys-screen-row-text">
          <h4>큰 업데이트를 차트 창에 표시</h4>
          <p>거래일에는 20:00 뒤에, 휴일에는 바로 한 번 보여 드립니다</p>
        </div>
        <Switch checked={on} ariaLabel="큰 업데이트 표시" onChange={setOn} />
      </section>
    </SettingsGroup>
  );
}

function PastRelease({ release, newest }: { readonly release: ReleaseNote; readonly newest: boolean }) {
  const [opened, setOpened] = useState(newest);
  const closeSettings = useSelectionStore((s) => s.closeDialog);
  return (
    <li>
      <button type="button" className="sys-row-button" aria-expanded={opened} onClick={() => setOpened(!opened)}>
        <b className="num">{release.version}</b>
        <span>{releaseSummary(release)}</span>
        {release.publishedAtMs !== null && <small className="num">{formatKstMinute(release.publishedAtMs / 1000)}</small>}
      </button>
      {opened && <ReleaseGroups items={release.items} onLeave={(place) => { if (!place.opensDialog) closeSettings(); }} />}
    </li>
  );
}

function PastReleases() {
  const notes = useReleaseNotes();
  const mark = useMarkReleases();
  useEffect(() => {
    if (notes.data !== undefined) mark("read");
  }, [notes.data, mark]);
  return (
    <SettingsGroup title="지난 업데이트">
      {notes.isPending ? (
        <Skeleton label="지난 업데이트를 불러오는 중입니다" />
      ) : notes.isError ? (
        <ErrorState message="지난 업데이트를 불러오지 못했습니다" retry={() => void notes.refetch()} />
      ) : notes.data.releases.length === 0 ? (
        <p className="sys-group-note">아직 올린 업데이트가 없습니다</p>
      ) : (
        <ul className="release-past">{notes.data.releases.map((release, index) => <PastRelease key={release.version} release={release} newest={index === 0} />)}</ul>
      )}
    </SettingsGroup>
  );
}

export function AboutMenuContent() {
  const signedIn = useInboxEnabled();
  return (
    <section aria-label="정보" className="sys-groups">
      <VersionGroup />
      {signedIn && <NewsGroup />}
      {signedIn && <PastReleases />}
    </section>
  );
}
