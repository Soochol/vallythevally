import { describe, expect, it } from "vitest";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import {
  computeRrgBounds,
  dartReportUrl,
  disclosureCategoryLabel,
  disclosureCountFor,
  disclosureTitle,
  isCorrection,
  mergeSameDisclosures,
  filterDisclosures,
  formatReceiptDay,
  formatRrgIndex,
  groupDisclosuresByDay,
  projectRrgPoint,
  rrgArrowPolygon,
  rrgQuadrantLabel,
  rrgTrailSegments,
} from "./proFormat";

const sampleSeries: MarketOverviewRrgSeries[] = [
  {
    code: "301",
    name: "HBM·AI반도체",
    quadrant: "leading",
    changeRate: 3.45,
    memberCount: 24,
    points: [
      { date: "2026-11-05", rsRatio: 99.2, rsMomentum: 100.4 },
      { date: "2026-11-09", rsRatio: 102.5, rsMomentum: 101.8 },
    ],
  },
];

const sampleDisclosures: MarketOverviewDisclosureItem[] = [
  { code: "005930", name: "삼성전자", market: "kospi", category: "shareholder", reportName: "자기주식 취득 결정", receiptNo: "202611090001", receiptDate: "20261109", filer: "삼성전자", remarks: "", changeRate: 2.4 },
  { code: "000660", name: "SK하이닉스", market: "kospi", category: "contract", reportName: "단일판매·공급계약체결", receiptNo: "202611090002", receiptDate: "20261109", filer: "SK하이닉스", remarks: "", changeRate: 4.1 },
  { code: "196170", name: "알테오젠", market: "kosdaq", category: "earnings", reportName: "영업(잠정)실적", receiptNo: "202611080001", receiptDate: "20261108", filer: "알테오젠", remarks: "", changeRate: null },
];

describe("proFormat", () => {
  it("RRG 경계는 비대칭으로 보이는 머리와 궤적에 맞추고 100선을 항상 포함한다", () => {
    const asymmetric: MarketOverviewRrgSeries[] = [
      {
        code: "301",
        name: "주도A",
        quadrant: "leading",
        changeRate: 2.5,
        memberCount: 10,
        points: [
          { date: "2026-11-05", rsRatio: 100.8, rsMomentum: 100.2 },
          { date: "2026-11-09", rsRatio: 103.0, rsMomentum: 101.2 },
        ],
      },
      {
        code: "302",
        name: "꼬리큰점B",
        quadrant: "leading",
        changeRate: 0.4,
        memberCount: 8,
        points: [
          { date: "2026-11-05", rsRatio: 85.0, rsMomentum: 88.0 },
          { date: "2026-11-09", rsRatio: 101.0, rsMomentum: 100.6 },
        ],
      },
    ];
    const bounds = computeRrgBounds(asymmetric, [asymmetric[0]!]);
    expect(bounds.minX).toBeCloseTo(99.75, 6);
    expect(bounds.maxX).toBeCloseTo(103.25, 6);
    expect(bounds.minY).toBeCloseTo(99.75, 6);
    expect(bounds.maxY).toBeCloseTo(101.45, 6);
    expect(bounds.minX).toBeLessThan(100);
    expect(bounds.maxX).toBeGreaterThan(103.0);
    expect(bounds.minY).toBeLessThan(100);
    expect(bounds.maxY).toBeGreaterThan(101.2);
    expect(bounds.maxX - 100).not.toBeCloseTo(100 - bounds.minX, 2);
    expect(bounds.maxX - bounds.minX).not.toBeCloseTo(bounds.maxY - bounds.minY, 2);

    const withTail = computeRrgBounds(asymmetric, asymmetric);
    expect(withTail.minX).toBeLessThan(85.0);
    expect(withTail.minY).toBeLessThan(88.0);

    const empty = computeRrgBounds([], []);
    expect(empty).toEqual({ minX: 99.75, maxX: 100.25, minY: 99.75, maxY: 100.25 });
  });

  it("RRG 좌표 투영, 궤적 경로와 화살표를 계산한다", () => {
    const bounds = computeRrgBounds(sampleSeries);
    expect(bounds.minX).toBeLessThan(99.2);
    expect(bounds.maxX).toBeGreaterThan(102.5);
    expect(bounds.minY).toBeLessThan(100);
    expect(bounds.maxY).toBeGreaterThan(101.8);

    const center = projectRrgPoint({ rsRatio: 100, rsMomentum: 100 }, bounds, 500, 300, 20);
    const leading = projectRrgPoint({ rsRatio: 102.5, rsMomentum: 101.8 }, bounds, 500, 300, 20);
    expect(leading.x).toBeGreaterThan(center.x);
    expect(leading.y).toBeLessThan(center.y);

    expect(rrgTrailSegments([center])).toEqual([]);
    expect(rrgTrailSegments([center, { x: center.x + 0.3, y: center.y }])).toEqual([]);
    const trailPoints = [
      { x: 100, y: 200 },
      { x: 120, y: 180 },
      { x: 120.2, y: 180.1 },
      { x: 150, y: 160 },
      { x: 190, y: 150 },
    ];
    const segments = rrgTrailSegments(trailPoints);
    expect(segments).toHaveLength(3);
    expect(segments.map((segment) => segment.age)).toEqual([1 / 3, 2 / 3, 1]);

    expect(rrgArrowPolygon([center])).toBe("");
    const horizontalArrow = rrgArrowPolygon(
      [
        { x: 100, y: 100 },
        { x: 140, y: 100 },
      ],
      12,
      5.5,
    );
    const arrowCorners = horizontalArrow.split(" ");
    expect(arrowCorners).toHaveLength(3);
    expect(arrowCorners[0]).toBe("145.4,100.0");

    expect(rrgQuadrantLabel("leading")).toBe("주도");
    expect(rrgQuadrantLabel("improving")).toBe("강해지는 중");
    expect(rrgQuadrantLabel("weakening")).toBe("힘 빠지는 중");
    expect(rrgQuadrantLabel("lagging")).toBe("소외");
    expect(formatRrgIndex(101.456)).toBe("101.46");
  });

  it("공시 분류와 필터를 서식화한다", () => {
    expect(disclosureCategoryLabel("contract")).toBe("수주·계약");
    expect(disclosureCategoryLabel("capital")).toBe("증자·CB");
    expect(disclosureCountFor(sampleDisclosures, "all")).toBe(3);
    expect(disclosureCountFor(sampleDisclosures, "contract")).toBe(1);
    expect(disclosureCountFor(sampleDisclosures, "capital")).toBe(0);
    expect(filterDisclosures(sampleDisclosures, "all")).toHaveLength(3);
    expect(filterDisclosures(sampleDisclosures, "shareholder").map((row) => row.code)).toEqual(["005930"]);
  });

  it("공시를 접수일로 묶고 오늘·올해·지난해 날짜를 다르게 적는다", () => {
    expect(groupDisclosuresByDay(sampleDisclosures).map((day) => [day.receiptDate, day.items.map((item) => item.code)])).toEqual([
      ["20261109", ["005930", "000660"]],
      ["20261108", ["196170"]],
    ]);
    expect(groupDisclosuresByDay([])).toEqual([]);
    expect(formatReceiptDay("20261109", "2026-11-09")).toBe("오늘 11.09");
    expect(formatReceiptDay("20261108", "2026-11-09")).toBe("11.08");
    expect(formatReceiptDay("20251230", "2026-01-02")).toBe("2025.12.30");
    expect(formatReceiptDay("", "2026-11-09")).toBe("");
  });

  it("같은 회사의 같은 공시는 가장 최근 것 하나에 건수를 적는다", () => {
    const contract = { ...sampleDisclosures[0]!, code: "012450", reportName: "단일판매ㆍ공급계약체결" };
    const merged = mergeSameDisclosures([{ ...contract, receiptNo: "2" }, { ...contract, receiptNo: "1", reportName: "단일판매·공급계약체결(자율공시)" }, { ...contract, code: "005930" }]);
    expect(merged.map(({ latest, count }) => [latest.code, latest.receiptNo, count])).toEqual([["012450", "2", 2], ["005930", contract.receiptNo, 1]]);
  });

  it("정정 머리를 떼어 공시 이름을 짧게 적고 14자리 접수번호만 DART 주소로 만든다", () => {
    expect(isCorrection("[기재정정]단일판매ㆍ공급계약체결")).toBe(true);
    expect(isCorrection("단일판매ㆍ공급계약체결")).toBe(false);
    expect([
      "[기재정정]단일판매ㆍ공급계약체결",
      " 유상증자결정 ",
      "주요사항보고서(전환사채권발행결정)",
      "연결재무제표기준영업(잠정)실적(공정공시)",
      "매출액또는손익구조30%(대규모법인은15%)이상변경",
      "현금ㆍ현물배당결정",
      "신규시설투자등",
      "단일판매ㆍ공급계약체결(자회사의 주요경영사항)",
      "주권매매거래정지 (주식의 병합, 분할 등 전자등록 변경, 말소)",
      "현금ㆍ현물배당을위한주주명부폐쇄(기준일)결정",
    ].map(disclosureTitle)).toEqual(["공급계약 체결", "유상증자 결정", "전환사채 발행 결정", "잠정 실적(연결)", "매출·손익 큰 변동", "배당 결정", "신규시설투자등", "공급계약 체결 · 자회사", "거래정지", "배당 기준일 결정"]);
    expect(dartReportUrl("20261109000101")).toBe("https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261109000101");
    for (const receiptNo of ["", "202611090001", "2026110900010a", "20261109000101&x=1"]) expect(dartReportUrl(receiptNo)).toBeNull();
  });
});
