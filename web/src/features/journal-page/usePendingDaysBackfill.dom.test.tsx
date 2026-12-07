// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { usePendingDaysBackfill } from "./usePendingDaysBackfill";

resetDomAfterEach();

function Harness({
  scopeKey,
  enabled,
  pendingDays,
  isFetching,
  isError,
  refetch,
}: {
  readonly scopeKey: string;
  readonly enabled: boolean;
  readonly pendingDays: number;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly refetch: () => Promise<unknown>;
}) {
  usePendingDaysBackfill({ scopeKey, enabled, pendingDays, isFetching, isError, refetch });
  return null;
}

test("F23: usePendingDaysBackfill은 오류 후 복구 시 동일 pendingDays라도 가드를 해제하고 백필을 재개한다", () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <Harness scopeKey="acc-1|2026-11" enabled pendingDays={2} isFetching={false} isError={false} refetch={refetch} />,
  );
  expect(refetch).toHaveBeenCalledTimes(1);

  view.rerender(
    <Harness scopeKey="acc-1|2026-11" enabled pendingDays={2} isFetching={false} isError={true} refetch={refetch} />,
  );
  expect(refetch).toHaveBeenCalledTimes(1);

  view.rerender(
    <Harness scopeKey="acc-1|2026-11" enabled pendingDays={2} isFetching={false} isError={false} refetch={refetch} />,
  );
  expect(refetch).toHaveBeenCalledTimes(2);
});
