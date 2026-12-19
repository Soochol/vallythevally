import { describe, expect, it } from "vitest";
import {
  buildParticleField,
  createSimulation,
  FORM_GAIN,
  FORM_SIZE,
  MAX_FRAME_DT_MS,
  MAX_PARTICLES,
  MIN_PARTICLES,
  NARROW_BREAKPOINT,
  PARTICLE_AREA_PX,
  particleCount,
  particleEase,
  POINTER_RADIUS,
  resolveHeroTagText,
  stageRect,
  stepSimulation,
  stillParticleCount,
  TRANSITION_SWEEP,
  transitionOf,
} from "./particleField";
import { HOLD_RATIO, REPLAY_SCENE_INDEX, STEP_COUNT } from "./scrollProgress";

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function expectAllInRange(
  values: ArrayLike<number>,
  count: number,
  min: number,
  max: number,
  label: string,
): void {
  expect(values.length, `${label}.length`).toBe(count);
  for (let i = 0; i < count; i++) {
    const value = values[i];
    if (value === undefined || !(value >= min && value <= max)) {
      expect(value, `${label}[${i}]`).toBeGreaterThanOrEqual(min);
      expect(value, `${label}[${i}]`).toBeLessThanOrEqual(max);
      return;
    }
  }
}

describe("particleCount", () => {
  it("화면 크기에 따라 width*height/300을 1500~5200 범위로 자른다", () => {
    const cases: readonly [number, number][] = [
      [320, 480],
      [390, 844],
      [1440, 900],
      [3840, 2160],
    ];
    for (const [width, height] of cases) {
      const count = particleCount(width, height);
      expect(count).toBeGreaterThanOrEqual(MIN_PARTICLES);
      expect(count).toBeLessThanOrEqual(MAX_PARTICLES);
    }
    expect(particleCount(320, 480)).toBe(MIN_PARTICLES);
    expect(particleCount(1440, 900)).toBe(Math.round((1440 * 900) / PARTICLE_AREA_PX));
    expect(particleCount(3840, 2160)).toBe(MAX_PARTICLES);
  });
});

describe("buildParticleField", () => {
  it("같은 입력에서 8개 형상의 좌표·속성·조립 순서·주인공·주석을 결정적으로 생성한다", () => {
    const options = {
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: particleCount(1440, 900),
      compact: false,
    };
    const first = buildParticleField(options);
    const second = buildParticleField(options);
    expect(first.xs).toHaveLength(STEP_COUNT);
    expect(first.heroes).toHaveLength(STEP_COUNT);
    expect(first.annotations).toHaveLength(STEP_COUNT);
    for (let form = 0; form < STEP_COUNT; form++) {
      expect(Array.from(first.xs[form]!)).toEqual(Array.from(second.xs[form]!));
      expect(Array.from(first.ys[form]!)).toEqual(Array.from(second.ys[form]!));
      expect(Array.from(first.colors[form]!)).toEqual(Array.from(second.colors[form]!));
      expect(Array.from(first.alphas[form]!)).toEqual(Array.from(second.alphas[form]!));
      expect(Array.from(first.orders[form]!)).toEqual(Array.from(second.orders[form]!));
      expect(first.heroes[form]).toEqual(second.heroes[form]);
      expect(first.annotations[form]).toEqual(second.annotations[form]);
    }
    expect(Array.from(first.phase)).toEqual(Array.from(second.phase));
    expect(Array.from(first.size)).toEqual(Array.from(second.size));
    expect(Array.from(first.sign)).toEqual(Array.from(second.sign));
  });

  const scenarios = [
    {
      name: "desktop",
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: particleCount(1440, 900),
      compact: false,
    },
    {
      name: "mobile",
      width: 390,
      height: 844,
      stage: stageRect(390, 844),
      count: particleCount(390, 844),
      compact: 390 < NARROW_BREAKPOINT,
    },
    {
      name: "still-desktop",
      width: 600,
      height: 260,
      stage: { x: 20, y: 20, w: 560, h: 220 },
      count: stillParticleCount(600, 260),
      compact: false,
    },
    {
      name: "still-mobile",
      width: 350,
      height: 200,
      stage: { x: 20, y: 20, w: 310, h: 160 },
      count: stillParticleCount(350, 200),
      compact: true,
    },
  ];

  it.each(scenarios)(
    "$name 크기에서 8개 형상의 모든 좌표·속성·주인공이 유효 범위 안에 있다",
    (scenario) => {
      const field = buildParticleField(scenario);
      expect(field.count).toBe(scenario.count);
      expect(field.xs).toHaveLength(STEP_COUNT);
      expect(field.ys).toHaveLength(STEP_COUNT);
      expect(field.colors).toHaveLength(STEP_COUNT);
      expect(field.alphas).toHaveLength(STEP_COUNT);
      expect(field.orders).toHaveLength(STEP_COUNT);
      expect(field.heroes).toHaveLength(STEP_COUNT);
      for (let form = 0; form < STEP_COUNT; form++) {
        const hero = field.heroes[form]!;
        expect(hero.x, `${scenario.name} hero[${form}].x`).toBeGreaterThanOrEqual(0);
        expect(hero.x, `${scenario.name} hero[${form}].x`).toBeLessThanOrEqual(scenario.width);
        expect(hero.y, `${scenario.name} hero[${form}].y`).toBeGreaterThanOrEqual(0);
        expect(hero.y, `${scenario.name} hero[${form}].y`).toBeLessThanOrEqual(scenario.height);
        expectAllInRange(field.xs[form]!, field.count, 0, scenario.width, `${scenario.name} form ${form} x`);
        expectAllInRange(field.ys[form]!, field.count, 0, scenario.height, `${scenario.name} form ${form} y`);
        expectAllInRange(field.colors[form]!, field.count, 0, 2, `${scenario.name} form ${form} color`);
        expectAllInRange(field.alphas[form]!, field.count, 0, 2, `${scenario.name} form ${form} alpha`);
        expectAllInRange(field.orders[form]!, field.count, 0, 1, `${scenario.name} form ${form} order`);
      }
      expectAllInRange(field.size, field.count, 1.6 - 1e-5, 2.6 + 1e-5, `${scenario.name} size`);
    },
  );

  it("형상 05~08은 유사 패턴 강조·백테스트 곡선/지도·MFE/MAE·워드마크 원형 주인공을 갖는다", () => {
    const stage = stageRect(1440, 900);
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage,
      count: 2000,
      compact: false,
    });

    const boxCount = Math.floor(field.count * 0.07);
    let boxOnPerimeter = 0;
    const cols = 4;
    const gapX = stage.w * 0.05;
    const gapY = stage.h * 0.09;
    const cw = (stage.w - gapX * (cols - 1)) / cols;
    const ch = (stage.h - gapY * 2) / 3;
    const bx = stage.x - 8;
    const by = stage.y - 8;
    const bw = cw + 16;
    const bh = ch + 16;
    for (let i = 0; i < boxCount; i++) {
      const x = field.xs[4]![i]!;
      const y = field.ys[4]![i]!;
      const nearEdge = Math.abs(x - bx) < 1 || Math.abs(x - (bx + bw)) < 1 || Math.abs(y - by) < 1 || Math.abs(y - (by + bh)) < 1;
      if (nearEdge) boxOnPerimeter += 1;
    }
    expect(boxOnPerimeter).toBe(boxCount);

    const matchedCells = new Set<number>();
    for (let i = boxCount; i < field.count; i++) {
      if (field.colors[4]![i] === 1) {
        const col = Math.min(cols - 1, Math.max(0, Math.floor((field.xs[4]![i]! - stage.x) / (cw + gapX))));
        const row = Math.min(2, Math.max(0, Math.floor((field.ys[4]![i]! - stage.y) / (ch + gapY))));
        matchedCells.add(row * cols + col);
      }
    }
    expect([...matchedCells].sort((a, b) => a - b)).toEqual([5, 6, 10]);

    const gridCount = Math.floor(field.count * 0.3);
    const realCount = Math.floor(field.count * 0.3);
    const ghostCount = Math.floor(field.count * 0.2);
    const holdCount = Math.floor(field.count * 0.05);
    const holdStart = gridCount + realCount + ghostCount;
    const expectedHoldX = stage.x + 0.7 * stage.w;
    for (let i = holdStart; i < holdStart + holdCount; i++) {
      expect(field.xs[5]![i]).toBeCloseTo(expectedHoldX, 1);
    }
    const gridMinY = Math.min(...Array.from(field.ys[5]!.slice(0, gridCount)));
    expect(gridMinY).toBeGreaterThanOrEqual(stage.y + stage.h * 0.73);

    const pathCount = Math.floor(field.count * 0.4);
    const lineCount = Math.floor(field.count * 0.07);
    const fillCount = Math.floor(field.count * 0.33);
    const mfeCount = Math.floor(field.count * 0.1);
    const mfeStart = pathCount + lineCount + fillCount;
    const maeStart = mfeStart + mfeCount;
    for (let i = mfeStart; i < maeStart; i++) {
      expect(field.colors[6]![i]).toBe(1);
      expect(field.xs[6]![i]).toBeCloseTo(stage.x + 0.62 * stage.w, 1);
    }
    for (let i = maeStart; i < field.count; i++) {
      expect(field.colors[6]![i]).toBe(2);
      expect(field.xs[6]![i]).toBeCloseTo(stage.x + 0.33 * stage.w, 1);
    }

    const tickCount = Math.floor(field.count * 0.16);
    const redTicks = Array.from(field.colors[7]!.slice(0, tickCount)).filter((c) => c === 1).length;
    expect(redTicks).toBeGreaterThan(0);
    expect(field.heroes[7]!.round).toBe(1);
    expect(field.heroes[7]!.size).toBeGreaterThanOrEqual(10);
    expect(field.heroes[3]!.metricTag).toMatch(/^\+\d+\.\d%$/);
  });

  it("조립 순서는 봉·곡선에서 왼쪽→오른쪽, 호가에서 현재가→바깥으로 증가한다", () => {
    const stage = stageRect(1440, 900);
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage,
      count: 2000,
      compact: false,
    });
    const midX = stage.x + stage.w * 0.5;

    const form1Left: number[] = [];
    const form1Right: number[] = [];
    for (let i = 0; i < field.count; i++) {
      if (field.xs[1]![i]! < midX) form1Left.push(field.orders[1]![i]!);
      else form1Right.push(field.orders[1]![i]!);
    }
    expect(mean(form1Right)).toBeGreaterThan(mean(form1Left) + 0.3);

    const bookNear: number[] = [];
    const bookFar: number[] = [];
    for (let i = 0; i < field.count; i++) {
      const row = field.rowOf[i]!;
      if (row >= field.rows * 2) continue;
      const dist = row < field.rows ? field.rows - row : row - field.rows + 1;
      if (dist <= 2) bookNear.push(field.orders[2]![i]!);
      else if (dist >= field.rows - 1) bookFar.push(field.orders[2]![i]!);
    }
    expect(mean(bookFar)).toBeGreaterThan(mean(bookNear) + 0.4);

    for (const form of [5, 6] as const) {
      const leftOrders: number[] = [];
      const rightOrders: number[] = [];
      for (let i = 0; i < field.count; i++) {
        if (field.xs[form]![i]! < midX) leftOrders.push(field.orders[form]![i]!);
        else rightOrders.push(field.orders[form]![i]!);
      }
      expect(mean(rightOrders)).toBeGreaterThan(mean(leftOrders) + 0.25);
    }
  });
});

describe("transitionOf", () => {
  it("장 앞 58%는 유지하고 뒤 42%에 걸쳐 전이하며 끝값을 자른다", () => {
    const start = transitionOf(-0.2);
    expect(start.from).toBe(0);
    expect(start.to).toBe(1);
    expect(start.move).toBe(0);
    expect(start.blend).toBe(0);
    expect(start.gain).toBeCloseTo(FORM_GAIN[0]);
    expect(start.sizeScale).toBeCloseTo(FORM_SIZE[0]);

    const holdEnd = transitionOf(HOLD_RATIO / STEP_COUNT);
    expect(holdEnd.from).toBe(0);
    expect(holdEnd.to).toBe(1);
    expect(holdEnd.move).toBeCloseTo(0);

    const mid = transitionOf((2 + HOLD_RATIO + (1 - HOLD_RATIO) * 0.5) / STEP_COUNT);
    expect(mid.from).toBe(2);
    expect(mid.to).toBe(3);
    expect(mid.move).toBeCloseTo(0.5);
    expect(mid.blend).toBeCloseTo(0.5);
    expect(mid.sizeScale).toBeCloseTo((FORM_SIZE[2] + FORM_SIZE[3]) / 2);
    expect(mid.gain).toBeCloseTo((FORM_GAIN[2] + FORM_GAIN[3]) / 2);

    const end = transitionOf(1.5);
    expect(end.from).toBe(STEP_COUNT - 1);
    expect(end.to).toBe(STEP_COUNT - 1);
    expect(end.move).toBe(0);
    expect(end.blend).toBe(0);
    expect(end.gain).toBeCloseTo(FORM_GAIN[7]);
    expect(end.sizeScale).toBeCloseTo(FORM_SIZE[7]);
  });
});

describe("particleEase", () => {
  it("조립 순서 order에 따라 TRANSITION_SWEEP만큼 출발을 늦추고 끝에서 1에 닿는다", () => {
    expect(particleEase(0, 0)).toBe(0);
    expect(particleEase(1 / (1 + TRANSITION_SWEEP), 0)).toBeCloseTo(1);
    expect(particleEase(0, 1)).toBe(0);
    expect(particleEase(TRANSITION_SWEEP / (1 + TRANSITION_SWEEP), 1)).toBeCloseTo(0);
    expect(particleEase(1, 1)).toBeCloseTo(1);
    expect(particleEase(0.5, 0)).toBeGreaterThan(particleEase(0.5, 0.8));
  });
});

describe("resolveHeroTagText", () => {
  it("장별 이름표를 고정 문구·복기 시각·등락률·빈 값으로 해석한다", () => {
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: 1500,
      compact: false,
    });
    expect(resolveHeroTagText(0, field, 0)).toBe("체결 1건");
    expect(resolveHeroTagText(1, field, 1 / STEP_COUNT)).toBe("현재가");
    expect(resolveHeroTagText(2, field, (REPLAY_SCENE_INDEX + HOLD_RATIO * 0.5) / STEP_COUNT)).toBe("10:24:52.316");
    expect(resolveHeroTagText(3, field, 3 / STEP_COUNT)).toMatch(/^\+\d+\.\d%$/);
    expect(resolveHeroTagText(4, field, 4 / STEP_COUNT)).toBe("끈 구간");
    expect(resolveHeroTagText(5, field, 5 / STEP_COUNT)).toBe("진입");
    expect(resolveHeroTagText(6, field, 6 / STEP_COUNT)).toBe("청산");
    expect(resolveHeroTagText(7, field, 7 / STEP_COUNT)).toBe("");
  });
});

describe("stepSimulation", () => {
  it("스프링이 목표 좌표로 끌어당기고 120px 안의 포인터만 밀어내며 주인공도 목표를 추적한다", () => {
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: 1500,
      compact: false,
    });
    const sim = createSimulation(field, 1);
    const targetX = field.xs[1]![0]!;
    const targetY = field.ys[1]![0]!;
    sim.px[0] = targetX + 100;
    sim.py[0] = targetY - 80;
    const beforeDist = Math.hypot(sim.px[0]! - targetX, sim.py[0]! - targetY);
    const holdForm1 = transitionOf(1 / STEP_COUNT);

    stepSimulation(field, sim, holdForm1, { active: false, x: 0, y: 0 }, 0, 16.7, 16.7);
    const afterDist = Math.hypot(sim.px[0]! - targetX, sim.py[0]! - targetY);
    expect(afterDist).toBeLessThan(beforeDist);

    const nearSim = createSimulation(field, 1);
    const farSim = createSimulation(field, 1);
    const baseSim = createSimulation(field, 1);
    const px0 = field.xs[1]![0]!;
    const py0 = field.ys[1]![0]!;
    stepSimulation(field, baseSim, holdForm1, { active: false, x: 0, y: 0 }, 0, 16.7, 16.7);
    stepSimulation(field, nearSim, holdForm1, { active: true, x: px0 - 30, y: py0 }, 0, 16.7, 16.7);
    stepSimulation(field, farSim, holdForm1, { active: true, x: px0 - (POINTER_RADIUS + 40), y: py0 }, 0, 16.7, 16.7);
    expect(nearSim.px[0]!).toBeGreaterThan(baseSim.px[0]!);
    expect(farSim.px[0]!).toBeCloseTo(baseSim.px[0]!, 5);

    const heroSim = createSimulation(field, 0);
    const toScene7 = transitionOf(7 / STEP_COUNT);
    const startHeroDist = Math.hypot(heroSim.heroX - field.heroes[7]!.x, heroSim.heroY - field.heroes[7]!.y);
    for (let step = 0; step < 30; step++) {
      stepSimulation(field, heroSim, toScene7, { active: false, x: 0, y: 0 }, step * 0.016, 16.7, step * 16.7);
    }
    const endHeroDist = Math.hypot(heroSim.heroX - field.heroes[7]!.x, heroSim.heroY - field.heroes[7]!.y);
    expect(endHeroDist).toBeLessThan(startHeroDist);
    expect(heroSim.heroRound).toBeCloseTo(1);
  });

  it("프레임 간격 dtMs는 50ms 상한으로 자른다", () => {
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: 1500,
      compact: false,
    });
    const capped = createSimulation(field, 1);
    const huge = createSimulation(field, 1);
    capped.px[0] = field.xs[1]![0]! + 60;
    huge.px[0] = field.xs[1]![0]! + 60;
    const holdForm1 = transitionOf(1 / STEP_COUNT);

    stepSimulation(field, capped, holdForm1, { active: false, x: 0, y: 0 }, 0, MAX_FRAME_DT_MS, 50);
    stepSimulation(field, huge, holdForm1, { active: false, x: 0, y: 0 }, 0, 5000, 5000);
    expect(huge.px[0]).toBeCloseTo(capped.px[0]!, 5);
    expect(huge.vx[0]).toBeCloseTo(capped.vx[0]!, 5);
  });
});
