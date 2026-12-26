import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { usePhoneLive } from "./usePhoneVisibility";

interface PhoneHeaderSlotNodes {
  readonly titleEl: HTMLDivElement | null;
  readonly statusEl: HTMLDivElement | null;
  readonly actionsEl: HTMLDivElement | null;
}

export interface PhoneHeaderSlotsValue extends PhoneHeaderSlotNodes {
  readonly hasCustomTitle: boolean;
  readonly setTitleEl: (node: HTMLDivElement | null) => void;
  readonly setStatusEl: (node: HTMLDivElement | null) => void;
  readonly setActionsEl: (node: HTMLDivElement | null) => void;
  readonly claimTitle: (owner: string, claimed: boolean) => void;
}

const PhoneHeaderSlotsContext = createContext<PhoneHeaderSlotsValue | null>(null);

export function PhoneHeaderSlotsProvider({ children }: { readonly children: ReactNode }) {
  const [nodes, setNodes] = useState<PhoneHeaderSlotNodes>({
    titleEl: null,
    statusEl: null,
    actionsEl: null,
  });
  const [titleOwners, setTitleOwners] = useState<readonly string[]>([]);

  const setTitleEl = useCallback((node: HTMLDivElement | null) => {
    setNodes((prev) => (prev.titleEl === node ? prev : { ...prev, titleEl: node }));
  }, []);

  const setStatusEl = useCallback((node: HTMLDivElement | null) => {
    setNodes((prev) => (prev.statusEl === node ? prev : { ...prev, statusEl: node }));
  }, []);

  const setActionsEl = useCallback((node: HTMLDivElement | null) => {
    setNodes((prev) => (prev.actionsEl === node ? prev : { ...prev, actionsEl: node }));
  }, []);

  const claimTitle = useCallback((owner: string, claimed: boolean) => {
    setTitleOwners((prev) => {
      const present = prev.includes(owner);
      if (claimed && !present) return [...prev, owner];
      if (!claimed && present) return prev.filter((item) => item !== owner);
      return prev;
    });
  }, []);

  const value = useMemo<PhoneHeaderSlotsValue>(
    () => ({
      titleEl: nodes.titleEl,
      statusEl: nodes.statusEl,
      actionsEl: nodes.actionsEl,
      hasCustomTitle: titleOwners.length > 0,
      setTitleEl,
      setStatusEl,
      setActionsEl,
      claimTitle,
    }),
    [nodes.titleEl, nodes.statusEl, nodes.actionsEl, titleOwners.length, setTitleEl, setStatusEl, setActionsEl, claimTitle],
  );

  return (
    <PhoneHeaderSlotsContext.Provider value={value}>
      {children}
    </PhoneHeaderSlotsContext.Provider>
  );
}

export function usePhoneHeaderSlots(): PhoneHeaderSlotsValue | null {
  return useContext(PhoneHeaderSlotsContext);
}

export interface PhoneHeaderPortalProps {
  readonly owner: string;
  readonly active?: boolean;
  readonly titleSlot?: ReactNode;
  readonly statusSlot?: ReactNode;
  readonly actions?: ReactNode;
}

export function PhoneHeaderPortal({
  owner,
  active: requested,
  titleSlot,
  statusSlot,
  actions,
}: PhoneHeaderPortalProps) {
  const live = usePhoneLive();
  const active = requested ?? live.active;
  const slots = usePhoneHeaderSlots();
  const claimTitle = slots?.claimTitle;
  const hasTitle = active && titleSlot !== undefined && titleSlot !== null;

  useLayoutEffect(() => {
    if (!claimTitle || !hasTitle) return;
    claimTitle(owner, true);
    return () => claimTitle(owner, false);
  }, [claimTitle, owner, hasTitle]);

  if (!active || !slots) return null;

  return (
    <>
      {hasTitle && slots.titleEl ? createPortal(titleSlot, slots.titleEl) : null}
      {statusSlot !== undefined && statusSlot !== null && slots.statusEl
        ? createPortal(statusSlot, slots.statusEl)
        : null}
      {actions !== undefined && actions !== null && slots.actionsEl
        ? createPortal(actions, slots.actionsEl)
        : null}
    </>
  );
}
