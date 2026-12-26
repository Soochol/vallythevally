import { lazy, type RefObject, Suspense, useEffect, useRef, useState } from "react";
import type { ChartController } from "../../chart/ChartController";
import type { ChartPricePoint } from "../../chart/priceLink";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { isIndexCode } from "../../lib/symbol";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import { useDrawingSession } from "../../stores/drawingSession";
import { useCell } from "../../stores/layout";
import { passVisitorGate } from "../../stores/visitorGate";
import { PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import type { PriceRequest } from "../price-order/chartOrder";

const ChartPriceOrder = lazy(() => import("../price-order/ChartPriceOrder").then((module) => ({ default: module.ChartPriceOrder })));

const BUTTON_PX = 20;
const AXIS_OVERLAP_PX = 8;
const POPOVER_AXIS_GAP_PX = 12;
const POPOVER_PRICE_GAP_PX = 8;

interface OpenMenu extends PriceRequest {
  readonly x: number;
  readonly y: number;
}

interface Props {
  readonly cellId: WindowId;
  readonly name: string;
  readonly ctl: RefObject<ChartController | null>;
  readonly ready: boolean;
  readonly points: ValueStore<ChartPricePoint | null>;
  readonly axisWidth: number;
}

export function ChartPriceMenu({ cellId, name, ctl, ready, points, axisWidth }: Props) {
  const { symbol } = useCell(cellId);
  const isIndex = isIndexCode(symbol);
  const phone = useMediaQuery(PHONE_QUERY);
  const drawing = useDrawingSession((s) => s.tool !== null || s.mode !== null);
  const [held] = useState(() => createValueStore<ChartPricePoint | null>(null));
  const pointed = useStoreValue(points, (point) => point);
  const kept = useStoreValue(held, (point) => point);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [previewTop] = useState(() => createValueStore<number | null>(null));
  const lineTop = useStoreValue(previewTop, (top) => top);
  const [everReady, setEverReady] = useState(ready);
  if (ready && !everReady) setEverReady(true);
  const root = useRef<HTMLDivElement>(null);
  const opened = useRef(0);
  const shown = kept ?? pointed;
  useEffect(() => {
    if (drawing && menu === null) held.set(null);
  }, [drawing, menu, held]);
  const close = () => {
    setMenu(null);
    held.set(null);
  };
  const orders = everReady && !isIndex && !phone;
  const button = ready && shown !== null && (menu !== null || !drawing);
  const items: MenuItem[] = menu === null || !isIndex ? [] : [
    { kind: "action", label: "이 가격에 수평선", glyph: "priceLine", onSelect: () => {
      if (passVisitorGate("drawing")) surfaceFor(cellId)?.placeHorizontalLineAtPrice(menu.price);
    } },
  ];
  return (
    <>
      <div ref={root} data-chart-control className="phone:hidden">
        {button && (
          <button
            type="button"
            tabIndex={-1}
            data-testid="chart-price-plus"
            data-price={shown.price}
            aria-label={`${formatPrice(shown.price, isIndex)}원 메뉴`}
            aria-haspopup={isIndex ? "menu" : "dialog"}
            aria-expanded={menu !== null}
            className="absolute z-[var(--z-chart-hud)] grid place-items-center rounded-s bg-raised text-text shadow-dialog hover:bg-overlay"
            style={{ right: axisWidth - AXIS_OVERLAP_PX, top: (lineTop ?? shown.y) - BUTTON_PX / 2, width: BUTTON_PX, height: BUTTON_PX }}
            onPointerEnter={() => held.set(shown)}
            onPointerLeave={() => { if (menu === null) held.set(null); }}
            onClick={(event) => {
              if (menu !== null) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const middle = rect.top + rect.height / 2;
              const beside = rect.right - AXIS_OVERLAP_PX + POPOVER_AXIS_GAP_PX;
              held.set(shown);
              opened.current += 1;
              setMenu({
                seq: opened.current,
                price: shown.price,
                x: rect.left,
                y: rect.bottom,
                anchor: { left: beside, right: beside, top: middle - POPOVER_PRICE_GAP_PX, bottom: middle + POPOVER_PRICE_GAP_PX },
              });
            }}
          >
            <PlusIcon size={12} />
          </button>
        )}
        {menu !== null && isIndex && (
          <Menu
            label="이 가격 메뉴"
            root={root}
            items={items}
            frame={{ title: formatPrice(menu.price, isIndex) }}
            className="fixed text-s"
            style={{ left: menu.x, top: menu.y, minWidth: 200 }}
            onClose={close}
          />
        )}
      </div>
      {orders && (
        <Suspense fallback={null}>
          <ChartPriceOrder cellId={cellId} code={symbol} name={name} ctl={ctl} axisWidth={axisWidth} request={menu} plusRoot={root} previewTop={previewTop} onClose={close} />
        </Suspense>
      )}
    </>
  );
}
