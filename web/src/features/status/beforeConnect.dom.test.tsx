// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { resetDomAfterEach } from "../../test/domSetup";
import { useBeforeConnect } from "./beforeConnect";

resetDomAfterEach();

const source = (broker: MarketSourceStatus["broker"]): MarketSourceStatus => ({
  broker, keyId: null, alias: null, state: "noKey", problem: null, step: null, retryAt: null, features: [], feedBroker: null,
});

test("시세 공급원이 알려지면 증권사 이름 없는 연결 안내가 뜨고 연결되면 사라진다", () => {
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null });
  const hook = renderHook(() => useBeforeConnect());
  expect(hook.result.current).toBeNull();
  act(() => useKiwoomLinkStore.getState().receiveSourcePush(source("kis")));
  expect(hook.result.current?.title).toBe("시세 키를 넣으면 시세가 보입니다");
  act(() => useKiwoomLinkStore.getState().receiveSourcePush(source("kiwoom")));
  expect(hook.result.current).toBeNull();
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null });
});
