import "./phoneAlerts.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useScreens } from "../../api/screener";
import { useRealtimeStore } from "../../stores/realtime";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import type { PhoneScreenProps } from "../phone-shell/registry";
import {
  Badge,
  EmptyState,
  PHONE_VIRTUAL_OVERSCAN,
  SectionTabs,
  Segmented,
  type SegmentedOption,
  type TabItem,
  VirtualList,
} from "../phone-ui";
import { AlertCard } from "./AlertCard";
import {
  countUnreadAlerts,
  filterAlertRecords,
  isRealtimeLive,
  kstDateKey,
  resolveAlertSection,
} from "./alertDomain";
import { startScreenerEntryObserver, usePhoneAlertsStore } from "./alertStore";
import { RulesSection } from "./RulesSection";
import type { AlertFilterScope, AlertRecord, AlertSection } from "./types";

const BASE_CARD_ROW_HEIGHT = 136;
const EVIDENCE_CARD_ROW_HEIGHT = 228;

const SCOPE_OPTIONS: readonly SegmentedOption<AlertFilterScope>[] = [
  { value: "today", label: "오늘" },
  { value: "all", label: "전체" },
];

export function PhoneAlertsScreen({
  scrollRef,
  section,
  onOpenStock,
  onSetSection,
  onOpenSearch,
}: PhoneScreenProps) {
  const [scope, setScope] = useState<AlertFilterScope>("today");

  const connection = useRealtimeStore((state) => state.connection);
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const records = usePhoneAlertsStore((state) => state.records);
  const disabledScreenIds = usePhoneAlertsStore((state) => state.disabledScreenIds);
  const markRead = usePhoneAlertsStore((state) => state.markRead);
  const markAllRead = usePhoneAlertsStore((state) => state.markAllRead);
  const screensQuery = useScreens();

  useEffect(() => startScreenerEntryObserver(), []);

  const activeSection = resolveAlertSection(section);
  const todayKey = kstDateKey(serverNow(serverTimeOrigin));
  const visibleRecords = useMemo(
    () => filterAlertRecords(records, scope, todayKey),
    [records, scope, todayKey],
  );
  const unreadCount = useMemo(() => countUnreadAlerts(records), [records]);
  const hasAnyEvidence = useMemo(
    () => visibleRecords.some((record) => record.evidence.length > 0),
    [visibleRecords],
  );

  const enabledRulesCount = useMemo(() => {
    const screens = screensQuery.data?.screens ?? [];
    if (screens.length === 0) return 0;
    let enabled = 0;
    for (const screen of screens) {
      if (!disabledScreenIds.includes(screen.id)) enabled += 1;
    }
    return enabled;
  }, [screensQuery.data?.screens, disabledScreenIds]);

  const realtimeLive = isRealtimeLive(connection);

  const tabItems = useMemo<readonly (Omit<TabItem, "id"> & { readonly id: AlertSection })[]>(
    () => [
      {
        id: "inbox",
        label: "받은 알림",
        count: records.length > 0 ? records.length : undefined,
      },
      {
        id: "rules",
        label: "내 규칙",
        count: enabledRulesCount > 0 ? enabledRulesCount : undefined,
      },
    ],
    [records.length, enabledRulesCount],
  );

  const renderAlertRow = useCallback(
    (record: AlertRecord) => (
      <AlertCard record={record} onOpenStock={onOpenStock} onMarkRead={markRead} />
    ),
    [onOpenStock, markRead],
  );

  const rowKey = useCallback((record: AlertRecord) => record.id, []);

  return (
    <div className="phone-shell-screen phone-alerts-screen">
      <PhoneShellHeader
        title="알림"
        onOpenSearch={onOpenSearch}
        actions={!realtimeLive ? <Badge tone="warning">실시간 아님</Badge> : undefined}
      />

      <SectionTabs<AlertSection>
        label="알림 구획"
        idPrefix="phone-alerts"
        items={tabItems}
        value={activeSection}
        onChange={onSetSection}
        className="phone-alerts-tabs"
        panelClassName="phone-alerts-panel"
      >
        {activeSection === "inbox" ? (
          <>
            {records.length > 0 && (
              <div className="phone-alerts-toolbar">
                <Segmented<AlertFilterScope>
                  label="알림 기간"
                  options={SCOPE_OPTIONS}
                  value={scope}
                  onChange={setScope}
                  className="phone-alerts-scope"
                />
                {unreadCount > 0 && (
                  <button
                    type="button"
                    className="btn-ghost phone-alerts-mark-all"
                    onClick={markAllRead}
                  >
                    모두 읽음
                  </button>
                )}
              </div>
            )}

            {visibleRecords.length === 0 ? (
              <div ref={scrollRef} className="phone-shell-scroll phone-alerts-empty-wrap">
                {records.length > 0 && scope === "today" ? (
                  <EmptyState
                    kind="none"
                    title="오늘 받은 알림이 없습니다"
                    action="전체 보기"
                    onAction={() => setScope("all")}
                  >
                    이전 날짜에 받은 알림 기록을 보려면 전체 보기를 눌러 주세요.
                  </EmptyState>
                ) : (
                  <EmptyState kind="none" title="받은 알림이 없습니다">
                    실시간 스크리너에서 새 종목이 진입하면 이 브라우저에 기록됩니다.
                  </EmptyState>
                )}
              </div>
            ) : (
              <VirtualList
                items={visibleRecords}
                rowHeight={hasAnyEvidence ? EVIDENCE_CARD_ROW_HEIGHT : BASE_CARD_ROW_HEIGHT}
                overscan={PHONE_VIRTUAL_OVERSCAN}
                scrollRef={scrollRef}
                ariaLabel="받은 알림 목록"
                getKey={rowKey}
                renderRow={renderAlertRow}
                className="phone-alerts-vlist"
              />
            )}
          </>
        ) : (
          <div ref={scrollRef} className="phone-shell-scroll">
            <RulesSection />
          </div>
        )}
      </SectionTabs>
    </div>
  );
}

export default PhoneAlertsScreen;
