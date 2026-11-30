import { describe, expect, it } from "vitest";
import {
  buildParticleField,
  createSimulation,
  FORM_GAIN,
  FORM_SIZE,
  formatReplayClock,
  MAX_FRAME_DT_MS,
  MAX_PARTICLE_DELAY,
  MAX_PARTICLES,
  MIN_PARTICLES,
  NARROW_BREAKPOINT,
  particleCount,
  particleEase,
  POINTER_RADIUS,
  stageRect,
  stepSimulation,
  stillParticleCount,
  transitionOf,
} from "./particleField";
import { HOLD_RATIO, STEP_COUNT } from "./scrollProgress";

describe("particleCount", () => {
  it("화면 크기에 따라 700~2600 범위로 개수를 정한다", () => {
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
    expect(particleCount(1440, 900)).toBe(2492);
    expect(particleCount(3840, 2160)).toBe(MAX_PARTICLES);
  });
});

describe("buildParticleField", () => {
  it("같은 입력에서 모든 좌표와 속성을 결정적으로 생성한다", () => {
    const options = {
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: particleCount(1440, 900),
      compact: false,
      spanFullWidth: true,
    };
    const first = buildParticleField(options);
    const second = buildParticleField(options);
    for (let form = 0; form < STEP_COUNT; form++) {
      expect(Array.from(first.xs[form]!)).toEqual(Array.from(second.xs[form]!));
      expect(Array.from(first.ys[form]!)).toEqual(Array.from(second.ys[form]!));
      expect(Array.from(first.colors[form]!)).toEqual(Array.from(second.colors[form]!));
      expect(Array.from(first.alphas[form]!)).toEqual(Array.from(second.alphas[form]!));
    }
    expect(Array.from(first.delay)).toEqual(Array.from(second.delay));
    expect(Array.from(first.phase)).toEqual(Array.from(second.phase));
    expect(Array.from(first.size)).toEqual(Array.from(second.size));
  });

  it("데스크톱·모바일·정지 그림 크기에서 다섯 형태의 모든 좌표와 속성이 유효 범위 안에 있다", () => {
    const scenarios = [
      {
        name: "desktop",
        width: 1440,
        height: 900,
        stage: stageRect(1440, 900),
        count: particleCount(1440, 900),
        compact: false,
        spanFullWidth: true,
      },
      {
        name: "mobile",
        width: 390,
        height: 844,
        stage: stageRect(390, 844),
        count: particleCount(390, 844),
        compact: 390 < NARROW_BREAKPOINT,
        spanFullWidth: true,
      },
      {
        name: "still-desktop",
        width: 600,
        height: 260,
        stage: { x: 20, y: 20, w: 560, h: 220 },
        count: stillParticleCount(600, 260),
        compact: false,
        spanFullWidth: false,
      },
      {
        name: "still-mobile",
        width: 350,
        height: 200,
        stage: { x: 20, y: 20, w: 310, h: 160 },
        count: stillParticleCount(350, 200),
        compact: true,
        spanFullWidth: false,
      },
    ] as const;

    for (const scenario of scenarios) {
      const field = buildParticleField(scenario);
      expect(field.xs).toHaveLength(STEP_COUNT);
      for (let form = 0; form < STEP_COUNT; form++) {
        const fx = field.xs[form]!;
        const fy = field.ys[form]!;
        const fc = field.colors[form]!;
        const fa = field.alphas[form]!;
        for (let i = 0; i < field.count; i++) {
          expect(fx[i], `${scenario.name} form ${form} x[${i}]`).toBeGreaterThanOrEqual(0);
          expect(fx[i], `${scenario.name} form ${form} x[${i}]`).toBeLessThanOrEqual(scenario.width);
          expect(fy[i], `${scenario.name} form ${form} y[${i}]`).toBeGreaterThanOrEqual(0);
          expect(fy[i], `${scenario.name} form ${form} y[${i}]`).toBeLessThanOrEqual(scenario.height);
          expect(fc[i]).toBeGreaterThanOrEqual(0);
          expect(fc[i]).toBeLessThanOrEqual(2);
          expect(fa[i]).toBeGreaterThanOrEqual(0);
          expect(fa[i]).toBeLessThanOrEqual(2);
        }
      }
      for (let i = 0; i < field.count; i++) {
        expect(field.size[i]).toBeGreaterThanOrEqual(1.6 - 1e-5);
        expect(field.size[i]).toBeLessThanOrEqual(2.6 + 1e-5);
      }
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
    expect(end.gain).toBeCloseTo(FORM_GAIN[4]);
  });
});

describe("particleEase", () => {
  it("입자 지연이 최대 40%까지 출발을 늦추고 끝에서 1에 닿는다", () => {
    expect(particleEase(0, 0)).toBe(0);
    expect(particleEase(0.6, 0)).toBeCloseTo(1);
    expect(particleEase(0, MAX_PARTICLE_DELAY)).toBe(0);
    expect(particleEase(MAX_PARTICLE_DELAY, MAX_PARTICLE_DELAY)).toBe(0);
    expect(particleEase(0.7, MAX_PARTICLE_DELAY)).toBeCloseTo(0.5);
    expect(particleEase(1, MAX_PARTICLE_DELAY)).toBeCloseTo(1);
  });
});

describe("stepSimulation", () => {
  it("스프링이 목표 좌표로 끌어당기고 120px 안의 포인터만 밀어낸다", () => {
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: 700,
      compact: false,
      spanFullWidth: true,
    });
    const sim = createSimulation(field, 1);
    const targetX = field.xs[1]![0]!;
    const targetY = field.ys[1]![0]!;
    sim.px[0] = targetX + 100;
    sim.py[0] = targetY - 80;
    const beforeDist = Math.hypot(sim.px[0]! - targetX, sim.py[0]! - targetY);
    const holdForm1 = transitionOf(1 / STEP_COUNT);

    stepSimulation(field, sim, holdForm1, { active: false, x: 0, y: 0 }, 0, 16.7);
    const afterDist = Math.hypot(sim.px[0]! - targetX, sim.py[0]! - targetY);
    expect(afterDist).toBeLessThan(beforeDist);

    const nearSim = createSimulation(field, 1);
    const farSim = createSimulation(field, 1);
    const baseSim = createSimulation(field, 1);
    const px0 = field.xs[1]![0]!;
    const py0 = field.ys[1]![0]!;
    stepSimulation(field, baseSim, holdForm1, { active: false, x: 0, y: 0 }, 0, 16.7);
    stepSimulation(field, nearSim, holdForm1, { active: true, x: px0 - 30, y: py0 }, 0, 16.7);
    stepSimulation(field, farSim, holdForm1, { active: true, x: px0 - (POINTER_RADIUS + 40), y: py0 }, 0, 16.7);
    expect(nearSim.px[0]!).toBeGreaterThan(baseSim.px[0]!);
    expect(farSim.px[0]!).toBeCloseTo(baseSim.px[0]!, 5);
  });

  it("프레임 간격 dtMs는 50ms 상한으로 자른다", () => {
    const field = buildParticleField({
      width: 1440,
      height: 900,
      stage: stageRect(1440, 900),
      count: 700,
      compact: false,
      spanFullWidth: true,
    });
    const capped = createSimulation(field, 1);
    const huge = createSimulation(field, 1);
    capped.px[0] = field.xs[1]![0]! + 60;
    huge.px[0] = field.xs[1]![0]! + 60;
    const holdForm1 = transitionOf(1 / STEP_COUNT);

    stepSimulation(field, capped, holdForm1, { active: false, x: 0, y: 0 }, 0, MAX_FRAME_DT_MS);
    stepSimulation(field, huge, holdForm1, { active: false, x: 0, y: 0 }, 0, 5000);
    expect(huge.px[0]).toBeCloseTo(capped.px[0]!, 5);
    expect(huge.vx[0]).toBeCloseTo(capped.vx[0]!, 5);
  });
});

describe("formatReplayClock", () => {
  it("기준 시각 10:24:07.316에서 경과 초를 HH:MM:SS.mmm으로 표기하고 음수와 24시간을 정규화한다", () => {
    expect(formatReplayClock(0)).toBe("10:24:07.316");
    expect(formatReplayClock(1.5)).toBe("10:24:08.816");
    expect(formatReplayClock(3600)).toBe("11:24:07.316");
    expect(formatReplayClock(-5)).toBe("10:24:07.316");
    expect(formatReplayClock(14 * 3600)).toBe("00:24:07.316");
    expect(formatReplayClock(24 * 3600)).toBe("10:24:07.316");
  });
});
