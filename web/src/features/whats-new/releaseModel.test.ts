import { describe, expect, it } from "vitest";
import type { ReleaseItem, ReleaseNote } from "../../api/releaseNotes";
import { itemsByKind, mayPopUp, popupRelease, releaseSummary, unreadReleases } from "./releaseModel";

const item = (title: string, kind: ReleaseItem["kind"] = "new"): ReleaseItem => ({ kind, title, body: "", place: null, imageId: null });
const note = (version: string, publishedAtMs: number, big = false, items = [item(version)]): ReleaseNote => ({ version, big, items, publishedAtMs });
const at = (iso: string) => Date.parse(iso) / 1000;

describe("업데이트 글", () => {
  const releases = [note("2027.1.5", 500), note("2027.1.4", 400, true), note("2027.1.3", 300, true)];

  it("읽은 때 뒤에 올린 글만 안 읽은 글로 센다", () => {
    expect(unreadReleases({ releases, readThroughMs: 400, popupThroughMs: 400 }).map(({ version }) => version)).toEqual(["2027.1.5"]);
  });

  it("크게 알릴 글이 여러 번 밀렸으면 가장 최근 것 하나만 고르고, 프로필에서 읽었으면 고르지 않는다", () => {
    expect(popupRelease({ releases, readThroughMs: 0, popupThroughMs: 0 })?.version).toBe("2027.1.4");
    expect(popupRelease({ releases, readThroughMs: 0, popupThroughMs: 500 })).toBeNull();
    expect(popupRelease({ releases, readThroughMs: 500, popupThroughMs: 0 })).toBeNull();
  });

  it("거래일에는 20시부터, 휴일에는 언제나 가운데에 띄울 수 있다", () => {
    expect(mayPopUp(at("2027-01-04T19:59:00+09:00"), false)).toBe(false);
    expect(mayPopUp(at("2027-01-04T20:00:00+09:00"), false)).toBe(true);
    expect(mayPopUp(at("2027-01-05T07:30:00+09:00"), false)).toBe(false);
    expect(mayPopUp(at("2027-01-02T11:00:00+09:00"), true)).toBe(true);
  });

  it("한 줄 요약은 첫 이름과 나머지 개수이고 빈 종류는 묶지 않는다", () => {
    const mixed = note("2027.1.6", 600, false, [item("가", "fixed"), item("나"), item("다", "fixed")]);
    expect(releaseSummary(mixed)).toBe("가 외 2개");
    expect(itemsByKind(mixed.items).map(({ label, items }) => [label, items.length])).toEqual([["새로 생김", 1], ["고침", 2]]);
  });
});
