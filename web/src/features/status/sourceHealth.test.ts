import { beforeEach, describe, expect, it } from "vitest";
import { useOutageStore } from "./outageStore";
import { noteSourceHealth, primaryPhaseOf, resetSourceHealth } from "./sourceHealth";

const recoveries = () => useOutageStore.getState().recoveries;

describe("primaryPhaseOf", () => {
  it("kiwoom 항목의 단계를 읽는다", () => {
    expect(primaryPhaseOf("kiwoom=recovering")).toBe("recovering");
    expect(primaryPhaseOf("kis=outage; kiwoom=probing")).toBe("probing");
  });

  it("머리글이 없거나 모르는 값이면 null이다", () => {
    expect(primaryPhaseOf(null)).toBeNull();
    expect(primaryPhaseOf("")).toBeNull();
    expect(primaryPhaseOf("kiwoom=melting")).toBeNull();
    expect(primaryPhaseOf("kis=outage")).toBeNull();
  });
});

describe("noteSourceHealth", () => {
  beforeEach(() => {
    resetSourceHealth();
    useOutageStore.setState({ outage: null, recoveries: 0 });
  });

  it("복구 중으로 바뀔 때 한 번만 복구 신호를 낸다", () => {
    noteSourceHealth("kiwoom=outage");
    noteSourceHealth("kiwoom=probing");
    expect(recoveries()).toBe(0);
    noteSourceHealth("kiwoom=recovering");
    noteSourceHealth("kiwoom=recovering");
    expect(recoveries()).toBe(1);
  });

  it("머리글이 없는 응답은 상태를 바꾸지 않는다", () => {
    noteSourceHealth("kiwoom=recovering");
    noteSourceHealth(null);
    noteSourceHealth("kiwoom=recovering");
    expect(recoveries()).toBe(1);
  });

  it("복구가 끝나 up이 되었다가 다시 복구 중이 되면 새 신호를 낸다", () => {
    noteSourceHealth("kiwoom=recovering");
    noteSourceHealth("kiwoom=up");
    noteSourceHealth("kiwoom=recovering");
    expect(recoveries()).toBe(2);
  });
});
