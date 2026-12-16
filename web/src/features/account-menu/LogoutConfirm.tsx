import { useEffect, useState } from "react";
import { logoutPublic, type LogoutOptions } from "../../session/accountActions";
import { useLayerEscape } from "../../ui/Popover";
import { useCommand } from "../system-settings/useCommand";
import { Notice } from "../ui/Notice";
import { Switch } from "../ui/Switch";
import type { KeyStorage } from "./accountMenuView";
import { logoutWarningText, useLogoutPreflight, type LogoutPreflightDeps, type OpenOrdersNotice } from "./logoutCheck";
import "./account-menu.css";

interface Props {
  readonly storage: KeyStorage;
  readonly onCancel: () => void;
  readonly onDone?: () => void;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly className?: string;
  readonly preflightDeps?: LogoutPreflightDeps;
  readonly logout?: (options: LogoutOptions) => Promise<void>;
}

function renderOpenOrdersNotice(notice: OpenOrdersNotice) {
  switch (notice.kind) {
    case "none":
      return null;
    case "checking":
      return <Notice tone="info">미체결 주문을 확인하는 중입니다.</Notice>;
    case "open":
      return <Notice tone="warning">미체결 주문 {notice.count}건이 있습니다. 로그아웃해도 주문은 취소되지 않습니다.</Notice>;
    case "failed":
      return notice.knownCount > 0 ? (
        <Notice tone="warning">
          미체결 주문 {notice.knownCount}건이 있습니다. 로그아웃해도 주문은 취소되지 않습니다. 일부 계좌의 미체결은 확인하지 못했습니다.
        </Notice>
      ) : (
        <Notice tone="warning">미체결 주문을 확인하지 못했습니다. 로그아웃해도 이미 낸 주문은 취소되지 않습니다.</Notice>
      );
  }
}

export function LogoutConfirm({ storage, onCancel, onDone, onBusyChange, className, preflightDeps, logout = logoutPublic }: Props) {
  const command = useCommand();
  const preflight = useLogoutPreflight(preflightDeps);
  const [clearDeviceKeys, setClearDeviceKeys] = useState(false);
  const clearKeysActive = preflight.hasDeviceKeys && clearDeviceKeys;

  useEffect(() => {
    if (!preflight.hasDeviceKeys) setClearDeviceKeys(false);
  }, [preflight.hasDeviceKeys]);

  useEffect(() => {
    onBusyChange?.(command.busy);
    return () => onBusyChange?.(false);
  }, [command.busy, onBusyChange]);

  useLayerEscape(true, () => {
    if (!command.busy) onCancel();
    return true;
  });

  const doLogout = async () => {
    const done = await command.run(() => logout({ clearDeviceKeys: clearKeysActive }));
    if (done) onDone?.();
  };

  const openOrdersNotice = renderOpenOrdersNotice(preflight.openOrders);
  const showAccumulateNotice = preflight.accumulate.kind === "active_live";
  const hasNotices = openOrdersNotice !== null || showAccumulateNotice;

  return (
    <section
      role="alertdialog"
      aria-label="로그아웃 확인"
      className={className ? `acct-confirm ${className}` : "acct-confirm"}
    >
      <p className="text-m">{logoutWarningText(storage, clearKeysActive)}</p>
      {hasNotices && (
        <div className="acct-confirm-notices">
          {openOrdersNotice}
          {showAccumulateNotice && <Notice tone="warning">로그아웃 동안 모으기가 실행되지 않습니다.</Notice>}
        </div>
      )}
      {preflight.hasDeviceKeys && (
        <div className="acct-confirm-toggle">
          <Switch
            checked={clearKeysActive}
            onChange={setClearDeviceKeys}
            disabled={command.busy}
            label="이 기기에서 키도 지우기"
          />
        </div>
      )}
      {command.error && <p role="alert" className="text-m text-danger">{command.error}</p>}
      <div className="acct-confirm-actions">
        <button type="button" className="btn" autoFocus disabled={command.busy} onClick={onCancel}>취소</button>
        <button type="button" className="btn-danger" disabled={command.busy} onClick={() => void doLogout()}>로그아웃</button>
      </div>
    </section>
  );
}
