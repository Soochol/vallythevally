import { useEffect, useRef, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { ChartPricePoint } from "../../chart/priceLink";
import { rateFromLast } from "../../chart/priceLink";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import type { WindowId } from "../../layout/kinds";
import { formatPercent, formatPrice } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import { isIndexCode } from "../../lib/symbol";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import { useDrawingSession } from "../../stores/drawingSession";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";
import { PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { chartOrderTarget, type FoundOrderTarget, placeFromChart } from "../order/chartOrderTargets";
import { controllerFor } from "./controllers";

const BUTTON_PX = 20;
const AXIS_OVERLAP_PX = 8;
const PLOT_COVER_PX = BUTTON_PX - AXIS_OVERLAP_PX;
const ORDER_CHANGED_TEXT = "주문 수량이나 계좌가 바뀌어 보내지 않았습니다";

interface OpenMenu {
  readonly price: number;
  readonly x: number;
  readonly y: number;
  readonly order: FoundOrderTarget | null;
}

function orderItems(found: FoundOrderTarget, price: number): MenuItem[] {
  const block = found.target.blockAt(price);
  const item = (side: OrderSide): MenuItem => {
    const quantity = found.target.quantityAt(side, price);
    const reason = block ?? (quantity > 0 ? null : "주문 수량 없음");
    return {
      kind: "action",
      label: quantity > 0 ? `${SIDE_LABEL[side]} ${quantity.toLocaleString("ko-KR")}주` : SIDE_LABEL[side],
      disabled: reason !== null,
      disabledReason: reason ?? undefined,
      onSelect: () => {
        if (placeFromChart(found, { side, price, quantity }) === "changed") useSelectionStore.getState().showToast(ORDER_CHANGED_TEXT);
      },
    };
  };
  return [
    ...(found.hasRivals ? [{ kind: "heading" as const, label: found.target.accountText }] : []),
    item("buy"),
    item("sell"),
    { kind: "separator" },
  ];
}

export function ChartPriceMenu({ cellId, points, axisWidth }: { readonly cellId: WindowId; readonly points: ValueStore<ChartPricePoint | null>; readonly axisWidth: number }) {
  const { symbol, link } = useCell(cellId);
  const drawing = useDrawingSession((s) => s.tool !== null || s.mode !== null);
  const [held] = useState(() => createValueStore<ChartPricePoint | null>(null));
  const pointed = useStoreValue(points, (point) => (point !== null && point.fromAxis > PLOT_COVER_PX ? point : null));
  const kept = useStoreValue(held, (point) => point);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const shown = kept ?? pointed;
  useEffect(() => {
    if (drawing && menu === null) held.set(null);
  }, [drawing, menu, held]);
  if (menu === null && (drawing || shown === null)) return null;
  const isIndex = isIndexCode(symbol);
  const lastPrice = controllerFor(cellId)?.barsView()?.bars.at(-1)?.c ?? null;
  const rate = menu === null ? null : rateFromLast(menu.price, lastPrice);
  const items: MenuItem[] = menu === null ? [] : [
    ...(menu.order === null ? [] : orderItems(menu.order, menu.price)),
    { kind: "action", label: "이 가격에 수평선", onSelect: () => {
      if (passVisitorGate("drawing")) surfaceFor(cellId)?.placeHorizontalLineAtPrice(menu.price);
    } },
  ];
  return (
    <div ref={root} data-chart-control className="phone:hidden">
      {shown !== null && (
        <button
          type="button"
          tabIndex={-1}
          data-testid="chart-price-plus"
          data-price={shown.price}
          aria-label={`${formatPrice(shown.price, isIndex)}원 메뉴`}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          className="absolute z-[var(--z-chart-hud)] grid place-items-center rounded-s bg-raised text-text shadow-dialog hover:bg-overlay"
          style={{ right: axisWidth - AXIS_OVERLAP_PX, top: shown.y - BUTTON_PX / 2, width: BUTTON_PX, height: BUTTON_PX }}
          onPointerEnter={() => held.set(shown)}
          onPointerLeave={() => { if (menu === null) held.set(null); }}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            held.set(shown);
            setMenu({ price: shown.price, x: rect.left, y: rect.bottom, order: isIndex ? null : chartOrderTarget(symbol, link) });
          }}
        >
          <PlusIcon size={12} />
        </button>
      )}
      {menu !== null && (
        <Menu
          label="이 가격 메뉴"
          root={root}
          items={items}
          frame={{ title: formatPrice(menu.price, isIndex), aside: rate === null ? undefined : `현재가 대비 ${formatPercent(rate)}` }}
          className="fixed text-s"
          style={{ left: menu.x, top: menu.y, minWidth: 200 }}
          onClose={() => {
            setMenu(null);
            held.set(null);
          }}
        />
      )}
    </div>
  );
}
