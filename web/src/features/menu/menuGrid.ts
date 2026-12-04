export type GridDirection = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export function isGridDirection(key: string): key is GridDirection {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown";
}

function pickNearestInRow<T>(row: readonly (T | null)[], targetColumn: number): T | null {
  const direct = row[targetColumn];
  if (direct !== undefined && direct !== null) return direct;
  let best: T | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let column = 0; column < row.length; column++) {
    const cell = row[column];
    if (cell === null || cell === undefined) continue;
    const distance = Math.abs(column - targetColumn);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = cell;
    }
  }
  return best;
}

function firstInRows<T>(rows: readonly (readonly (T | null)[])[]): T | null {
  for (const row of rows) {
    for (const cell of row) {
      if (cell !== null) return cell;
    }
  }
  return null;
}

function lastInRows<T>(rows: readonly (readonly (T | null)[])[]): T | null {
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = rows[r];
    if (!row) continue;
    for (let c = row.length - 1; c >= 0; c--) {
      const cell = row[c];
      if (cell !== null && cell !== undefined) return cell;
    }
  }
  return null;
}

export type GridStepResult<T> =
  | { kind: "cell"; cell: T }
  | { kind: "before-start" }
  | { kind: "stay" };

export function nextGridCell<T>(
  rows: readonly (readonly (T | null)[])[],
  current: T | null,
  direction: GridDirection,
  options: { wrapVertical: boolean },
): GridStepResult<T> {
  let currentRow = -1;
  let currentColumn = -1;
  if (current !== null) {
    for (let r = 0; r < rows.length && currentRow < 0; r++) {
      const row = rows[r];
      if (!row) continue;
      const column = row.indexOf(current);
      if (column >= 0) {
        currentRow = r;
        currentColumn = column;
      }
    }
  }

  if (currentRow < 0) {
    if (direction === "ArrowDown") {
      const first = firstInRows(rows);
      return first !== null ? { kind: "cell", cell: first } : { kind: "stay" };
    }
    if (direction === "ArrowUp") {
      const last = lastInRows(rows);
      return last !== null ? { kind: "cell", cell: last } : { kind: "stay" };
    }
    return { kind: "stay" };
  }

  const row = rows[currentRow];
  if (!row) return { kind: "stay" };

  if (direction === "ArrowRight") {
    for (let c = currentColumn + 1; c < row.length; c++) {
      const cell = row[c];
      if (cell !== null && cell !== undefined) return { kind: "cell", cell };
    }
    return { kind: "stay" };
  }

  if (direction === "ArrowLeft") {
    for (let c = currentColumn - 1; c >= 0; c--) {
      const cell = row[c];
      if (cell !== null && cell !== undefined) return { kind: "cell", cell };
    }
    return { kind: "stay" };
  }

  if (direction === "ArrowDown") {
    for (let r = currentRow + 1; r < rows.length; r++) {
      const candidate = rows[r];
      if (!candidate) continue;
      const hit = pickNearestInRow(candidate, currentColumn);
      if (hit !== null) return { kind: "cell", cell: hit };
    }
    if (options.wrapVertical) {
      for (let r = 0; r <= currentRow; r++) {
        const candidate = rows[r];
        if (!candidate) continue;
        const hit = pickNearestInRow(candidate, currentColumn);
        if (hit !== null) return { kind: "cell", cell: hit };
      }
    }
    return { kind: "stay" };
  }

  for (let r = currentRow - 1; r >= 0; r--) {
    const candidate = rows[r];
    if (!candidate) continue;
    const hit = pickNearestInRow(candidate, currentColumn);
    if (hit !== null) return { kind: "cell", cell: hit };
  }
  if (!options.wrapVertical) return { kind: "before-start" };
  for (let r = rows.length - 1; r >= currentRow; r--) {
    const candidate = rows[r];
    if (!candidate) continue;
    const hit = pickNearestInRow(candidate, currentColumn);
    if (hit !== null) return { kind: "cell", cell: hit };
  }
  return { kind: "stay" };
}
