export const CHART_SETTINGS_SECTIONS = [
  { id: "bars", label: "봉 · 선" },
  { id: "axes", label: "축 · 눈금" },
  { id: "time", label: "시간" },
] as const satisfies readonly { id: string; label: string }[];

export type ChartSettingsSectionId = (typeof CHART_SETTINGS_SECTIONS)[number]["id"];
