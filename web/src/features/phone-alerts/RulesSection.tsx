import { useScreens } from "../../api/screener";
import { type ScreenRun, useScreenerStore } from "../../stores/screener";
import { EmptyState, ErrorState, Skeleton } from "../phone-ui";
import { useEntryAlertPrefs, useEntryNotificationAccess } from "../screener/entryAlert";
import { Switch } from "../ui/Switch";
import { formatMinuteToTimeInput, parseTimeInputToMinute } from "./alertDomain";
import { usePhoneAlertsStore } from "./alertStore";

function screenRunStatusLabel(run: ScreenRun | undefined): string {
  if (run?.kind === "running") return "실행 중";
  if (run?.kind === "done") return `결과 ${run.result.rows.length.toLocaleString("ko-KR")}종목`;
  return "대기";
}

export function RulesSection() {
  const screensQuery = useScreens();
  const runs = useScreenerStore((state) => state.runs);
  const disabledScreenIds = usePhoneAlertsStore((state) => state.disabledScreenIds);
  const quietHours = usePhoneAlertsStore((state) => state.quietHours);
  const setScreenRuleEnabled = usePhoneAlertsStore((state) => state.setScreenRuleEnabled);
  const setQuietHours = usePhoneAlertsStore((state) => state.setQuietHours);
  const { prefs, setBadge, setSound, setBrowser } = useEntryAlertPrefs();
  const { access, requestPermission } = useEntryNotificationAccess();

  const screens = screensQuery.data?.screens ?? [];
  const browserBlocked = access === "denied" || access === "unsupported";
  const browserChecked = prefs.browser && access === "granted";

  const handleBrowserToggle = (next: boolean) => {
    if (!next) {
      setBrowser(false);
      return;
    }
    if (browserBlocked) {
      setBrowser(false);
      return;
    }
    if (access === "granted") {
      setBrowser(true);
      return;
    }
    void requestPermission().then((resolved) => {
      setBrowser(resolved === "granted");
    });
  };

  return (
    <div className="phone-alerts-rules">
      <section className="phone-alerts-group" aria-labelledby="phone-alerts-screens-heading">
        <h2 id="phone-alerts-screens-heading" className="phone-alerts-section-title">
          조건식 알림
        </h2>
        {screensQuery.isLoading ? (
          <Skeleton shape="row" rows={3} label="조건식 목록 불러오는 중" />
        ) : screensQuery.isError ? (
          <ErrorState
            message="조건식 목록을 받지 못했습니다"
            retry={() => {
              void screensQuery.refetch();
            }}
          />
        ) : screens.length === 0 ? (
          <EmptyState kind="none" title="저장한 조건식이 없습니다">
            탐색 탭의 스크리너에서 조건식을 저장하면 여기에서 알림을 켜고 끌 수 있습니다.
          </EmptyState>
        ) : (
          <ul className="phone-alerts-rule-list" aria-label="조건식 알림 목록">
            {screens.map((screen) => {
              const enabled = !disabledScreenIds.includes(screen.id);
              const statusLabel = screenRunStatusLabel(runs[screen.id]);
              return (
                <li key={screen.id} className="phone-alerts-rule-item" data-screen-rule={screen.id}>
                  <Switch
                    checked={enabled}
                    onChange={(next) => setScreenRuleEnabled(screen.id, next)}
                    ariaLabel={`${screen.name} 알림`}
                    className="phone-alerts-switch"
                    label={
                      <span className="phone-alerts-rule-text">
                        <span className="phone-alerts-rule-name">{screen.name}</span>
                        <span className="phone-alerts-rule-sub">
                          조건 {screen.conditions.length}개 · {statusLabel}
                        </span>
                      </span>
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="phone-alerts-group" aria-labelledby="phone-alerts-delivery-heading">
        <h2 id="phone-alerts-delivery-heading" className="phone-alerts-section-title">
          진입 알림 방식
        </h2>
        <div className="phone-alerts-card-box">
          <Switch
            checked={prefs.badge}
            onChange={setBadge}
            className="phone-alerts-switch"
            label="신규 진입 배지"
          />
          <Switch
            checked={prefs.sound}
            onChange={setSound}
            className="phone-alerts-switch"
            label="알림 소리"
          />
          <Switch
            checked={browserChecked}
            onChange={handleBrowserToggle}
            disabled={browserBlocked}
            className="phone-alerts-switch"
            label="브라우저 알림"
          />
          {access === "denied" && (
            <p className="phone-alerts-note">브라우저 설정에서 알림 권한이 차단되어 있습니다.</p>
          )}
          {access === "unsupported" && (
            <p className="phone-alerts-note">이 브라우저에서는 시스템 알림을 지원하지 않습니다.</p>
          )}
        </div>
      </section>

      <section className="phone-alerts-group" aria-labelledby="phone-alerts-quiet-heading">
        <h2 id="phone-alerts-quiet-heading" className="phone-alerts-section-title">
          조용한 시간
        </h2>
        <div className="phone-alerts-card-box">
          <Switch
            checked={quietHours.enabled}
            onChange={(enabled) => setQuietHours({ enabled })}
            className="phone-alerts-switch"
            label="조용한 시간"
          />
          <p className="phone-alerts-note">설정한 시간에는 알림을 조용히 기록합니다.</p>
          <div className="phone-alerts-quiet-times">
            <label className="phone-alerts-time-field">
              <span className="phone-alerts-time-label">시작</span>
              <input
                type="time"
                aria-label="조용한 시간 시작"
                className="phone-alerts-time-input num"
                value={formatMinuteToTimeInput(quietHours.startMinute)}
                disabled={!quietHours.enabled}
                onChange={(event) => {
                  const nextMinute = parseTimeInputToMinute(event.target.value);
                  if (nextMinute !== null) setQuietHours({ startMinute: nextMinute });
                }}
              />
            </label>
            <label className="phone-alerts-time-field">
              <span className="phone-alerts-time-label">끝</span>
              <input
                type="time"
                aria-label="조용한 시간 끝"
                className="phone-alerts-time-input num"
                value={formatMinuteToTimeInput(quietHours.endMinute)}
                disabled={!quietHours.enabled}
                onChange={(event) => {
                  const nextMinute = parseTimeInputToMinute(event.target.value);
                  if (nextMinute !== null) setQuietHours({ endMinute: nextMinute });
                }}
              />
            </label>
          </div>
        </div>
      </section>
    </div>
  );
}
