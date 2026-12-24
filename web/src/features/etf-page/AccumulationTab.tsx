import { useMemo, useState } from "react";
import { type EtfAccumulationWindow, useEtfAccumulation } from "../../api/etf";
import { PhoneAccumulationView } from "./PhoneAccumulationView";
import { type AccumulationCondition, filterAccumulationRows } from "./etfModel";
import type { AccumulationUrlState, AccumulationWindowOption } from "./etfUrlState";
import { computeRadarDomain, isRowInDomain } from "./radarLayout";

const toWindow = (value: AccumulationWindowOption): EtfAccumulationWindow => (value === "20" ? 20 : 5);

interface AccumulationTabProps {
  state: AccumulationUrlState;
  onChange: (next: AccumulationUrlState) => void;
  onOpenReverse: (code: string) => void;
}

export function AccumulationTab({ state, onChange, onOpenReverse }: AccumulationTabProps) {
  const { direction, window: windowOption, scope: style, filters, order, limit, scale, zoom } = state;
  const [tableQuery, setTableQuery] = useState("");
  const query = useEtfAccumulation(toWindow(windowOption), style, direction);

  const data = query.data ?? null;
  const conditions = useMemo(() => new Set<AccumulationCondition>(filters), [filters]);
  const filteredRows = useMemo(
    () => (data === null ? [] : filterAccumulationRows(data.rows, conditions, direction)),
    [data, conditions, direction],
  );
  const isZoomed = zoom !== "all";
  const radarDomain = useMemo(
    () => computeRadarDomain(filteredRows, direction, zoom, null),
    [filteredRows, direction, zoom],
  );
  const zoomedRows = useMemo(
    () => (isZoomed ? filteredRows.filter((row) => isRowInDomain(row, direction, radarDomain)) : filteredRows),
    [filteredRows, isZoomed, direction, radarDomain],
  );
  const trimmedTableQuery = tableQuery.trim().toLowerCase();
  const visibleTableRows = useMemo(() => {
    if (trimmedTableQuery === "") return zoomedRows;
    return zoomedRows.filter(
      (row) => row.name.toLowerCase().includes(trimmedTableQuery) || row.code.toLowerCase().includes(trimmedTableQuery),
    );
  }, [zoomedRows, trimmedTableQuery]);

  const hasNonDefault =
    direction !== "buy" ||
    windowOption !== "5" ||
    style !== "active" ||
    filters.length > 0 ||
    order !== null ||
    limit !== "20" ||
    scale !== "log" ||
    zoom !== "all";

  const toggleCondition = (key: AccumulationCondition, pressed: boolean) => {
    const next = pressed ? [...filters, key] : filters.filter((item) => item !== key);
    onChange({ ...state, filters: next, selected: null });
  };

  return (
    <PhoneAccumulationView
      state={state}
      direction={direction}
      windowOption={windowOption}
      style={style}
      conditions={conditions}
      hasNonDefault={hasNonDefault}
      isPending={query.isPending}
      isError={query.isLoadingError}
      onRetry={() => void query.refetch()}
      fromDate={data?.fromDate ?? null}
      toDate={data?.toDate ?? null}
      collectedDays={data?.collectedDays ?? 0}
      totalRows={data?.rows.length ?? 0}
      visibleTableRows={visibleTableRows}
      tableQuery={tableQuery}
      onTableQueryChange={setTableQuery}
      onToggleCondition={toggleCondition}
      onChange={onChange}
      onOpenReverse={onOpenReverse}
    />
  );
}
