export interface FlowFrame {
  readonly minutes: readonly number[];
  readonly main: readonly (number | null)[];
  readonly aux: readonly (number | null)[];
  readonly up: readonly number[];
  readonly down: readonly number[];
  readonly breaks: readonly boolean[];
}

export type FlowAuxStyle = "thin" | "dashed";

export interface FlowPlotSpec {
  readonly baseline: number;
  readonly fillAroundBaseline: boolean;
  readonly auxOnOwnScale: boolean;
  readonly auxStyle: FlowAuxStyle;
  readonly mainLabel: string;
  readonly auxLabel: string;
  readonly barsLabel: string;
  readonly formatValue: (value: number) => string;
  readonly formatAux: (value: number) => string;
  readonly formatBar: (value: number) => string;
}

export interface FlowReadout {
  readonly index: number;
  readonly minute: number;
  readonly main: number | null;
  readonly aux: number | null;
  readonly up: number;
  readonly down: number;
}

export interface FlowRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface FlowGeometry {
  readonly width: number;
  readonly height: number;
  readonly compact: boolean;
  readonly plot: FlowRect;
  readonly bars: FlowRect;
  readonly timeAxisY: number;
}

export interface FlowPalette {
  readonly text: string;
  readonly textMuted: string;
  readonly lineSubtle: string;
  readonly lineStrong: string;
  readonly up: string;
  readonly down: string;
  readonly upSoft: string;
  readonly downSoft: string;
  readonly surface: string;
  readonly raised: string;
  readonly labelFont: string;
  readonly tagFont: string;
}

export interface FlowValueDomain {
  readonly min: number;
  readonly max: number;
}
