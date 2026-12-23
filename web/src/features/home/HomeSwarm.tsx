import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useThemeMode } from "../../persist/useThemeMode";
import type { HomeStock } from "./homeStocks";
import { type HomeStockAnchor, HomeStockTip } from "./HomeStockTip";
import { createSwarmPainter, type SwarmPainter } from "./swarmPainter";

export function HomeSwarm({
  stocks,
  width,
  height,
  top,
  animate,
  replays,
  litCode,
  onPick,
}: {
  readonly stocks: readonly HomeStock[];
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly animate: boolean;
  readonly replays: number;
  readonly litCode: string | null;
  readonly onPick: (stock: HomeStock) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const painter = useRef<SwarmPainter | null>(null);
  const shown = useRef<{ readonly stocks: readonly HomeStock[]; readonly replays: number } | null>(null);
  const [settled, setSettled] = useState(false);
  const [hot, setHot] = useState<HomeStockAnchor | null>(null);
  const theme = useThemeMode();

  useEffect(() => {
    painter.current = createSwarmPainter(ref.current!, setSettled);
    return () => {
      painter.current?.destroy();
      painter.current = null;
      shown.current = null;
    };
  }, []);

  useEffect(() => {
    if (stocks.length === 0 || width === 0 || height === 0) return;
    const before = shown.current;
    const motion = !animate
      ? "still"
      : before === null || before.replays !== replays
        ? "intro"
        : before.stocks !== stocks
          ? "settle"
          : "still";
    shown.current = { stocks, replays };
    painter.current?.show({ stocks, width, height, top }, motion);
    setHot((current) => (motion === "settle" && current !== null ? (painter.current?.restingNode(current.stock.code) ?? null) : null));
  }, [stocks, width, height, top, animate, replays]);

  useEffect(() => painter.current?.repaint(), [theme]);
  useEffect(() => painter.current?.focus(hot?.stock.code ?? litCode), [hot, litCode]);
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => {
      if (alive) painter.current?.repaint();
    });
    return () => {
      alive = false;
    };
  }, []);

  const anchorAt = (event: PointerEvent<HTMLCanvasElement>): HomeStockAnchor | null => {
    const box = event.currentTarget.getBoundingClientRect();
    return painter.current?.nodeAt(event.clientX - box.left, event.clientY - box.top) ?? null;
  };

  return (
    <>
      <canvas
        ref={ref}
        className="home-swarm"
        data-settled={settled}
        data-hot={hot !== null}
        role="img"
        aria-label="종목별 등락률 분포. 왼쪽은 내린 종목, 오른쪽은 오른 종목이고 원의 크기는 거래대금입니다"
        onPointerMove={(event) => {
          const next = anchorAt(event);
          setHot((current) => (current?.stock.code === next?.stock.code ? current : next));
        }}
        onPointerLeave={() => setHot(null)}
        onPointerUp={(event) => {
          const target = anchorAt(event);
          if (target !== null && target.stock.code === hot?.stock.code) onPick(target.stock);
          else setHot(target);
        }}
      />
      {hot !== null && <HomeStockTip anchor={hot} width={width} height={height} />}
    </>
  );
}
