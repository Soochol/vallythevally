export { PhoneBottomNav, type PhoneBottomNavProps } from "./PhoneBottomNav";
export { PhoneShell, type PhoneShellProps } from "./PhoneShell";
export { PhoneShellHeader, type PhoneShellHeaderProps } from "./PhoneShellHeader";
export { type PhoneShellState, usePhoneShellStore } from "./phoneState";
export {
  createScreenRegistry,
  type PhoneScreenLoader,
  type PhoneScreenModule,
  type PhoneScreenProps,
  phoneScreenRegistry,
  type PhoneScreenRegistry,
  type PhoneStockContext,
  screenNameFromGlobPath,
} from "./registry";
export {
  buildPhoneUrl,
  isPhoneScreenName,
  isPhoneShellTab,
  parsePhoneRoute,
  PHONE_SCREEN_NAMES,
  PHONE_TAB_META,
  PHONE_TABS,
  type PhoneRoute,
  type PhoneScreenName,
  type PhoneTabMeta,
  tabForContentPage,
} from "./routes";
export {
  createVisibilityGate,
  PHONE_VISIBILITY_GRACE_MS,
  PhoneLiveProvider,
  type PhoneLiveValue,
  type PhoneVisibilityState,
  usePhoneLive,
  usePhoneSubscription,
  usePhoneVisibility,
  type VisibilityGate,
  type VisibilityGateOptions,
} from "./usePhoneVisibility";
