import { Component, type ReactNode } from "react";
import { useAppUpdateStore } from "../../stores/appUpdate";
import { EmptyState } from "../overlay/State";

export class ScreenPartError extends Error {}

export function loadScreenPart<T>(load: () => Promise<T>): Promise<T> {
  return load().catch((cause: unknown) => {
    useAppUpdateStore.getState().note("screen");
    throw new ScreenPartError("화면 조각을 받지 못했다", { cause });
  });
}

export function ScreenPartFailure({ reload = () => location.reload() }: { reload?: () => void }) {
  return <EmptyState kind="failed" title="화면을 받지 못했습니다" action="새로 고침" onAction={reload} />;
}

export class ScreenPartBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: unknown } {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (error instanceof ScreenPartError) return this.props.fallback ?? null;
    throw error;
  }
}
