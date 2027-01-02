import type { ReactNode } from "react";
import { PhoneHeaderSlotsProvider } from "../features/phone-shell/headerPortal";
import { PhoneShellHeader } from "../features/phone-shell/PhoneShellHeader";
import { PhoneViewRow } from "../features/phone-shell/PhoneViewRow";
import { PhoneViewsProvider, usePhoneViewRegistry } from "../features/phone-shell/phoneViews";

const NOOP = () => {};

export function PhoneFrame({ title, children }: { readonly title?: string; readonly children: ReactNode }) {
  const { registered, register } = usePhoneViewRegistry();
  return (
    <PhoneHeaderSlotsProvider>
      <PhoneViewsProvider register={register}>
        <PhoneShellHeader title={title} onOpenSearch={NOOP} />
        {registered && registered.items.length > 0 && <PhoneViewRow {...registered} />}
        {children}
      </PhoneViewsProvider>
    </PhoneHeaderSlotsProvider>
  );
}
