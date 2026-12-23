// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { symbolLogos } from "../../stores/symbolLogos";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import {
  ConsensusDots,
  DirectionBar,
  HorizontalCandle,
  MatrixCell,
  MatrixGrid,
  MiniHeatmap,
  PHONE_DENSITY_HEIGHT,
  PHONE_VIRTUAL_MAX_ROWS,
  PhoneStockRow,
  PhoneTable,
  type PhoneTableColumn,
  type PhoneTableSort,
  PriceText,
  RateBadge,
  SectionTabs,
  Sparkline,
  SymbolName,
  VirtualList,
} from "./index";

interface SampleRow {
  readonly code: string;
  readonly name: string;
  readonly price: string;
  readonly rate: string;
  readonly direction: "up" | "down" | "flat";
  readonly series: readonly number[];
}

const SAMPLE_ROWS: readonly SampleRow[] = [
  { code: "000660", name: "SK하이닉스", price: "214,500", rate: "+1.66%", direction: "up", series: [210000, 212000, 214500] },
  { code: "035420", name: "NAVER", price: "198,700", rate: "−1.44%", direction: "down", series: [201600, 199800, 198700] },
];

const COLUMNS: readonly [PhoneTableColumn<SampleRow, "name" | "price" | "rate" | "spark">, ...PhoneTableColumn<SampleRow, "name" | "price" | "rate" | "spark">[]] = [
  { key: "name", label: "종목", sortable: true, render: (row) => <SymbolName name={row.name} /> },
  { key: "price", label: "현재가", numeric: true, sortable: true, render: (row) => <PriceText>{row.price}</PriceText> },
  { key: "rate", label: "등락", numeric: true, sortable: true, render: (row) => <RateBadge direction={row.direction}>{row.rate}</RateBadge> },
  { key: "spark", label: "오늘", align: "center", render: (row) => <Sparkline values={row.series} prevClose={row.series[0]} /> },
];

beforeEach(() => {
  installDomShims();
});

resetDomAfterEach();

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PhoneTable", () => {
  it("첫 열 고정 표와 정렬·행 선택·밀도·기존 listRow 부품을 연결한다", () => {
    const onSort = vi.fn<(next: PhoneTableSort<"name" | "price" | "rate" | "spark">) => void>();
    const onRow = vi.fn<(row: SampleRow) => void>();
    const { container, rerender } = render(
      <PhoneTable
        columns={COLUMNS}
        rows={SAMPLE_ROWS}
        getRowKey={(row) => row.code}
        density="compact"
        sort={{ key: "price", direction: "desc" }}
        onSortChange={onSort}
        onRowClick={onRow}
        activeRowKey="000660"
        ariaLabel="종목 시세 표"
      />,
    );

    const table = screen.getByRole("table", { name: "종목 시세 표" });
    expect(table.getAttribute("data-density")).toBe("compact");
    expect(container.querySelector(".phone-table-wrap")).toBeTruthy();

    const priceHeader = container.querySelector("th[data-col='price']")!;
    expect(priceHeader.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(screen.getByRole("button", { name: "현재가" }));
    expect(onSort).toHaveBeenCalledWith({ key: "price", direction: "asc" });

    fireEvent.click(screen.getByRole("button", { name: "SK하이닉스" }));
    expect(onRow).toHaveBeenCalledTimes(1);
    expect(onRow).toHaveBeenCalledWith(SAMPLE_ROWS[0]);

    fireEvent.click(screen.getByText("198,700"));
    expect(onRow).toHaveBeenCalledTimes(2);
    expect(onRow).toHaveBeenLastCalledWith(SAMPLE_ROWS[1]);

    const svgs = container.querySelectorAll("tbody tr svg.phone-spark");
    expect(svgs).toHaveLength(2);

    rerender(
      <PhoneTable
        columns={COLUMNS}
        rows={SAMPLE_ROWS}
        getRowKey={(row) => row.code}
        density="spacious"
      />,
    );
    expect(container.querySelector("table")?.getAttribute("data-density")).toBe("spacious");
  });

  it("빈·불러오기·오류 상태를 기존 State 부품으로 보인다", () => {
    const retry = vi.fn();
    const { rerender } = render(<PhoneTable columns={COLUMNS} rows={[]} getRowKey={(row) => row.code} loading />);
    expect(screen.getByRole("status", { name: "불러오는 중" })).toBeTruthy();

    rerender(<PhoneTable columns={COLUMNS} rows={[]} getRowKey={(row) => row.code} error="시세를 받지 못했습니다" onRetry={retry} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(retry).toHaveBeenCalledTimes(1);

    rerender(<PhoneTable columns={COLUMNS} rows={[]} getRowKey={(row) => row.code} emptyTitle="관심종목이 없습니다" emptyKind="none" />);
    expect(screen.getByText("관심종목이 없습니다")).toBeTruthy();
  });
});

describe("시각화 부품", () => {
  it("Sparkline은 줄마다 SVG 하나와 전일 종가 기준 점선을 그린다", () => {
    const { container } = render(<Sparkline values={[10, 12, 15]} prevClose={11} filled label="오늘 흐름" />);
    const svgs = container.querySelectorAll("svg");
    expect(svgs).toHaveLength(1);
    expect(svgs[0]!.getAttribute("data-direction")).toBe("up");
    expect(svgs[0]!.querySelector("line.phone-spark-base")).toBeTruthy();
    expect(svgs[0]!.querySelector("polygon.phone-spark-fill")).toBeTruthy();
    expect(svgs[0]!.querySelector("polyline.phone-spark-line")).toBeTruthy();
  });

  it("DirectionBar와 ConsensusDots가 방향과 접근성 요약을 제공한다", () => {
    const { container } = render(
      <>
        <DirectionBar value={-35} maxAbs={100} label="외국인 순매도" />
        <ConsensusDots
          axes={[
            { key: "whale", label: "고래", direction: "up", strength: 0.9 },
            { key: "program", label: "프로그램", direction: "down", strength: 0.7 },
          ]}
        />
      </>,
    );
    const bar = screen.getByRole("img", { name: "외국인 순매도" });
    expect(bar.getAttribute("data-direction")).toBe("down");
    expect(container.querySelectorAll(".phone-consensus-dot")).toHaveLength(5);
    expect(screen.getByRole("img", { name: /합의 5점 매수 1 · 매도 1/ })).toBeTruthy();
  });

  it("MiniHeatmap은 캔버스 한 장으로 그리고 클릭한 타일을 알려 준다", () => {
    const fillRect = vi.fn();
    const fillText = vi.fn();
    const clearRect = vi.fn();
    const setTransform = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const measureText = vi.fn((text: string) => ({ width: text.length * 7 }));
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          fillRect,
          fillText,
          clearRect,
          setTransform,
          save,
          restore,
          measureText,
          fillStyle: "",
          font: "",
          globalAlpha: 1,
          textBaseline: "top",
        }) as unknown as CanvasRenderingContext2D,
    );

    const onSelect = vi.fn();
    const { container } = render(
      <MiniHeatmap
        width={200}
        height={40}
        variant="strip"
        tiles={[
          { id: "semi", label: "반도체", weight: 50, changeRate: 2.2 },
          { id: "ship", label: "조선", weight: 50, changeRate: -1.8 },
        ]}
        onSelect={onSelect}
      />,
    );

    const canvases = container.querySelectorAll("canvas");
    expect(canvases).toHaveLength(1);
    expect(fillRect).toHaveBeenCalled();

    const canvas = canvases[0]!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 200,
      bottom: 40,
      width: 200,
      height: 40,
      toJSON: () => ({}),
    });
    fireEvent.click(canvas, { clientX: 160, clientY: 20 });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "ship" }));
    getContext.mockRestore();
  });

  it("MatrixGrid와 MatrixCell이 교차 칸과 클릭 동작을 그린다", () => {
    const onClick = vi.fn();
    render(
      <MatrixGrid columns={2} ariaLabel="교차표">
        <MatrixCell value="72" tone="up" intensity={0.8} label="장초반 상승" onClick={onClick} />
        <MatrixCell value="—" empty />
      </MatrixGrid>,
    );
    const cellButton = screen.getByRole("button", { name: "장초반 상승" });
    expect(cellButton.getAttribute("data-tone")).toBe("up");
    fireEvent.click(cellButton);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByText("—").getAttribute("data-empty")).toBe("true");
  });
});

describe("SectionTabs", () => {
  it("탭 클릭과 가로 밀기로 구획을 바꾸고 표 가로 스크롤 안의 밀기는 무시한다", () => {
    const onChange = vi.fn();
    render(
      <SectionTabs
        label="종목 구획"
        idPrefix="hub"
        items={[
          { id: "book", label: "호가" },
          { id: "trades", label: "체결" },
          { id: "flow", label: "수급" },
        ]}
        value="book"
        onChange={onChange}
      >
        <div data-testid="panel-body">
          <div data-swipe-ignore="true" className="phone-table-wrap" data-testid="inner-table">
            <svg data-testid="inner-svg" width="20" height="10" />
          </div>
        </div>
      </SectionTabs>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "체결" }));
    expect(onChange).toHaveBeenCalledWith("trades");

    onChange.mockClear();
    const panel = screen.getByRole("tabpanel");
    fireEvent.pointerDown(panel, { pointerId: 1, button: 0, clientX: 220, clientY: 100 });
    fireEvent.pointerUp(panel, { pointerId: 1, button: 0, clientX: 120, clientY: 104 });
    expect(onChange).toHaveBeenCalledWith("trades");

    onChange.mockClear();
    const innerSvg = screen.getByTestId("inner-svg");
    fireEvent.pointerDown(innerSvg, { pointerId: 2, button: 0, clientX: 220, clientY: 100 });
    fireEvent.pointerUp(innerSvg, { pointerId: 2, button: 0, clientX: 100, clientY: 100 });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("VirtualList", () => {
  it("200줄 목록에서 화면과 앞뒤 6줄만 그려 상한 30줄을 넘지 않고 transform으로 이동한다", () => {
    const items = Array.from({ length: 200 }, (_, index) => ({ id: `row-${index}`, label: `종목 ${index}` }));
    const onVisible = vi.fn();
    const { container } = render(
      <VirtualList
        items={items}
        rowHeight={PHONE_DENSITY_HEIGHT.normal}
        viewportHeight={624}
        getKey={(item) => item.id}
        renderRow={(item) => <div>{item.label}</div>}
        onVisibleRangeChange={onVisible}
        ariaLabel="가상 종목 목록"
      />,
    );

    const list = container.querySelector(".phone-vlist") as HTMLDivElement;
    const initialRows = container.querySelectorAll("[data-virtual-index]");
    expect(initialRows.length).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(initialRows.length).toBe(18);
    expect(onVisible).toHaveBeenLastCalledWith(0, 12);

    list.scrollTop = PHONE_DENSITY_HEIGHT.normal * 80;
    fireEvent.scroll(list);

    const scrolledRows = container.querySelectorAll("[data-virtual-index]");
    expect(scrolledRows.length).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(scrolledRows.length).toBe(24);
    expect(onVisible).toHaveBeenLastCalledWith(80, 92);

    const windowEl = container.querySelector(".phone-vlist-window") as HTMLDivElement;
    expect(windowEl.style.transform).toBe(`translateY(${74 * PHONE_DENSITY_HEIGHT.normal}px)`);
  });

  it("items 길이가 줄면 scrollTop을 클램프해 상단 행(index 0)이 DOM에 유지된다", () => {
    const longItems = Array.from({ length: 120 }, (_, index) => ({ id: `row-${index}`, label: `종목 ${index}` }));
    const shortItems = longItems.slice(0, 3);
    const { container, rerender } = render(
      <VirtualList
        items={longItems}
        rowHeight={PHONE_DENSITY_HEIGHT.normal}
        viewportHeight={312}
        getKey={(item) => item.id}
        renderRow={(item) => <div>{item.label}</div>}
        ariaLabel="축소 검증 목록"
      />,
    );

    const list = container.querySelector(".phone-vlist") as HTMLDivElement;
    list.scrollTop = PHONE_DENSITY_HEIGHT.normal * 60;
    fireEvent.scroll(list);
    expect(container.querySelector("[data-virtual-index='0']")).toBeNull();

    rerender(
      <VirtualList
        items={shortItems}
        rowHeight={PHONE_DENSITY_HEIGHT.normal}
        viewportHeight={312}
        getKey={(item) => item.id}
        renderRow={(item) => <div>{item.label}</div>}
        ariaLabel="축소 검증 목록"
      />,
    );

    expect(container.querySelector("[data-virtual-index='0']")).not.toBeNull();
    expect(list.scrollTop).toBe(0);
  });
});

describe("HorizontalCandle과 PhoneStockRow", () => {
  it("HorizontalCandle은 유효한 데이터에서 심지·몸통·전일 종가 눈금을 그리고 없으면 아무것도 그리지 않는다", () => {
    const empty = render(<HorizontalCandle data={null} />);
    expect(empty.container.innerHTML).toBe("");
    empty.unmount();

    const { container } = render(
      <HorizontalCandle
        data={{ open: 71000, high: 73000, low: 70000, price: 72500, prevClose: 70500 }}
      />,
    );
    const svg = container.querySelector("svg[data-horizontal-candle]")!;
    expect(svg.getAttribute("data-direction")).toBe("up");
    expect(svg.getAttribute("aria-label")).toBe("오늘 저가 70,000 고가 73,000 시가 71,000");
    expect(svg.querySelector("line.phone-hcandle-wick")).not.toBeNull();
    expect(svg.querySelector("rect.phone-hcandle-body")).not.toBeNull();
    expect(svg.querySelector("line.phone-hcandle-prev")).not.toBeNull();

    const noPrev = render(
      <HorizontalCandle
        data={{ open: 72500, high: 73000, low: 70000, price: 71000, prevClose: null }}
      />,
    );
    const svgNoPrev = noPrev.container.querySelector("svg[data-horizontal-candle]")!;
    expect(svgNoPrev.getAttribute("data-direction")).toBe("down");
    expect(svgNoPrev.querySelector("line.phone-hcandle-prev")).toBeNull();
  });

  it("PhoneStockRow는 순위·ETF 글자 원·거래대금·신호·가로 캔들·현재가·등락률과 클릭을 처리한다", () => {
    const logoUrl = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E";
    vi.spyOn(symbolLogos, "image").mockImplementation((code) => (code === "069500" ? logoUrl : null));
    const wantSpy = vi.spyOn(symbolLogos, "want").mockImplementation(() => {});
    const onClick = vi.fn();

    const { container, rerender } = render(
      <PhoneStockRow
        code="069500"
        name="KODEX 200"
        kind="etf"
        rank={1}
        tradedMillionWon={3150}
        signalText="외국인 3일"
        candle={{ open: 34000, high: 35000, low: 33800, price: 34800, prevClose: 34100 }}
        quote={{ symbol: "069500", price: 34_800, change: 700, changeRate: 2.05, volume: 0, t: 0, source: "expected", venue: "combined" }}
        onClick={onClick}
      />,
    );

    const row = container.querySelector<HTMLButtonElement>("button.phone-stock-row")!;
    expect(row.querySelector(".phone-stock-row-rank")?.textContent).toBe("1");
    expect(row.querySelector(".symbol-mark img")).toBeNull();
    expect(row.querySelector(".symbol-mark")?.textContent).toBe("KO");
    expect(wantSpy).not.toHaveBeenCalledWith("069500");
    expect(row.querySelector("[data-symbol-name]")?.textContent).toBe("KODEX 200");
    expect(row.querySelector(".phone-stock-row-sub")?.textContent).toBe("31.5억 · 외국인 3일");
    expect(row.querySelector("em.phone-stock-row-signal")?.textContent).toBe("외국인 3일");
    expect(row.querySelector("svg[data-horizontal-candle]")?.getAttribute("data-direction")).toBe("up");
    expect(row.querySelector(".phone-stock-row-price")?.textContent).toContain("34,800*");
    expect(row.querySelector(".phone-stock-row-rate")?.getAttribute("data-direction")).toBe("up");

    fireEvent.click(row);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <PhoneStockRow
        code="005930"
        name="삼성전자"
        subText="순매수 +31.0억"
        tradedMillionWon={9999}
        candle={null}
        saved={{ price: 72000, changeRate: -1.2 }}
      />,
    );
    expect(row.querySelector(".phone-stock-row-sub")?.textContent).toBe("순매수 +31.0억");
    expect(row.querySelector("svg[data-horizontal-candle]")).toBeNull();
    expect(row.querySelector(".phone-stock-row-rate")?.getAttribute("data-direction")).toBe("down");

    rerender(
      <PhoneStockRow
        code="999999"
        name="999999"
        saved={{ price: null, changeRate: null }}
        unknown
        unknownId="row-unknown"
      />,
    );
    expect(row.querySelector("#row-unknown")?.textContent).toBe("찾을 수 없음");
    expect(row.querySelector(".phone-stock-row-quote")).toBeNull();

    rerender(
      <PhoneStockRow
        code="005930"
        name="삼성전자"
        saved={{ price: 72000, changeRate: 1.2 }}
        candle={{ open: 71000, high: 73000, low: 70000, price: 72000 }}
        hideMetrics
      />,
    );
    expect(row.querySelector(".phone-stock-row-quote")).toBeNull();
    expect(row.querySelector("svg[data-horizontal-candle]")).toBeNull();
  });
});
