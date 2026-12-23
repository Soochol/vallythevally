import type { Broker } from "../api/generated/contract/Broker";
import type { SystemMenuId } from "./settingsMenus";

export type SettingsDetail =
  | { readonly kind: "account-add"; readonly broker?: Broker }
  | { readonly kind: "key-restore" }
  | { readonly kind: "account"; readonly keyId: string }
  | { readonly kind: "vault-sync" }
  | { readonly kind: "bundle-import"; readonly file: File };

export type SettingsPlace =
  | { readonly at: "home" }
  | { readonly at: "menu"; readonly menu: SystemMenuId }
  | { readonly at: "detail"; readonly detail: SettingsDetail };

export type SettingsLayout = "desktop" | "phone";

export type SettingsTarget = SystemMenuId | SettingsDetail;

export type SettingsFocus =
  | { readonly kind: "keep" }
  | { readonly kind: "title" }
  | { readonly kind: "tab" }
  | { readonly kind: "opener"; readonly key: string };

export const menuOfDetail: Readonly<Record<SettingsDetail["kind"], SystemMenuId>> = {
  "account-add": "kiwoom",
  "key-restore": "kiwoom",
  account: "kiwoom",
  "vault-sync": "kiwoom",
  "bundle-import": "data",
};

export const HOME_PLACE: SettingsPlace = { at: "home" };

export const placeOfTarget = (target: SettingsTarget | undefined): SettingsPlace =>
  target === undefined ? HOME_PLACE : typeof target === "string" ? { at: "menu", menu: target } : { at: "detail", detail: target };

export function menuOfPlace(place: SettingsPlace, firstMenu: SystemMenuId): SystemMenuId {
  switch (place.at) {
    case "home":
      return firstMenu;
    case "menu":
      return place.menu;
    case "detail":
      return menuOfDetail[place.detail.kind];
  }
}

export function placeAbove(place: SettingsPlace, layout: SettingsLayout): SettingsPlace | null {
  switch (place.at) {
    case "home":
      return null;
    case "menu":
      return layout === "phone" ? HOME_PLACE : null;
    case "detail":
      return { at: "menu", menu: menuOfDetail[place.detail.kind] };
  }
}

export function detailOpenerKey(detail: { readonly kind: SettingsDetail["kind"]; readonly keyId?: string; readonly broker?: Broker }): string {
  if (detail.kind === "account") return `account:${detail.keyId}`;
  return detail.kind === "account-add" && detail.broker !== undefined ? `account-add:${detail.broker}` : detail.kind;
}

export function focusAfterMove(before: SettingsPlace | null, after: SettingsPlace, layout: SettingsLayout): SettingsFocus {
  if (after.at === "detail") return { kind: "title" };
  if (before === null) return after.at === "menu" && layout === "phone" ? { kind: "title" } : { kind: "tab" };
  if (before.at === "detail") return after.at === "menu" ? { kind: "opener", key: detailOpenerKey(before.detail) } : { kind: "tab" };
  if (after.at === "home") return { kind: "tab" };
  return before.at === "home" && layout === "phone" ? { kind: "title" } : { kind: "keep" };
}

export function focusAfterLayoutChange(place: SettingsPlace, layout: SettingsLayout): SettingsFocus {
  if (place.at === "detail") return { kind: "title" };
  return place.at === "menu" && layout === "phone" ? { kind: "title" } : { kind: "tab" };
}
