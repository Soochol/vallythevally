import { useEffect, useState } from "react";
import { logoutPublic, type LogoutOptions } from "../../session/accountActions";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { useCommand } from "../system-settings/useCommand";
import { Notice } from "../ui/Notice";
import { Switch } from "../ui/Switch";
import type { KeyStorage } from "./accountMenuView";
import { logoutWarningText, useLogoutPreflight, type LogoutPreflightDeps, type OpenOrdersNotice } from "./logoutCheck";
import "./account-menu.css";

export const LOGOUT_TITLE = "이 기기에서 로그아웃할까요?";
export const LOGOUT_LABEL = "로그아웃";
export const LOGOUT_CLEAR_KEYS_LABEL = "키 지우고 로그아웃";

interface Props {
  readonly storage: KeyStorage;
  readonly onCancel: () => void;
  readonly onDone?: () => void;
  readonly onBusyChange?: (busy: boolean) => void;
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

export function LogoutConfirm({ storage, onCancel, onDone, onBusyChange, preflightDeps, logout = logoutPublic }: Props) {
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

  const doLogout = async () => {
    const done = await command.run(() => logout({ clearDeviceKeys: clearKeysActive }));
    if (done) onDone?.();
  };

  const openOrdersNotice = renderOpenOrdersNotice(preflight.openOrders);
  const showAccumulateNotice = preflight.accumulate.kind === "active_live";
  const hasNotices = openOrdersNotice !== null || showAccumulateNotice;

  return (
    <ConfirmDialog
      title={LOGOUT_TITLE}
      confirmLabel={clearKeysActive ? LOGOUT_CLEAR_KEYS_LABEL : LOGOUT_LABEL}
      tone={clearKeysActive ? "danger" : "primary"}
      busy={command.busy}
      error={command.error}
      onConfirm={() => void doLogout()}
      onCancel={onCancel}
    >
      <p>{logoutWarningText(storage, clearKeysActive)}</p>
      {hasNotices && (
        <div className="acct-confirm-notices">
          {openOrdersNotice}
          {showAccumulateNotice && <Notice tone="warning">로그아웃 동안 모으기가 실행되지 않습니다.</Notice>}
        </div>
      )}
      {preflight.hasDeviceKeys && (
        <div className="acct-confirm-toggle">
          <Switch checked={clearKeysActive} onChange={setClearDeviceKeys} disabled={command.busy} label="이 기기에서 키도 지우기" />
        </div>
      )}
    </ConfirmDialog>
  );
}
