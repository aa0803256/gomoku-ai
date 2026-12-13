export const BOARD_SIZE = 15;

export function emptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0));
}

export function replayPosition(record, step) {
  const opening = record.initial_moves.map((move, index) => ({
    ...move,
    color: (index % 2) + 1,
  }));
  const moves = opening.concat(record.moves.slice(0, step));
  const board = emptyBoard();
  const moveNumbers = emptyBoard();
  moves.forEach(({ x, y, color }, index) => {
    board[y][x] = color;
    moveNumbers[y][x] = index + 1;
  });
  return {
    board,
    moveNumbers,
    lastMove: moves.at(-1) ?? null,
    result: step === record.moves.length ? record.result : null,
  };
}

export function formatTelemetry(telemetry) {
  if (!telemetry || typeof telemetry !== "object") return [];
  const items = [];
  if (telemetry.vcf === 1) {
    items.push({ label: "VCF 算杀命中", highlight: true });
  }
  if (Number.isInteger(telemetry.depth)) {
    items.push({ label: `深度 ${telemetry.depth} 层`, highlight: false });
  }
  if (Number.isInteger(telemetry.nodes)) {
    items.push({ label: `节点 ${telemetry.nodes.toLocaleString("en-US")}`, highlight: false });
  }
  if (Number.isInteger(telemetry.tt_hits)) {
    items.push({ label: `置换表 ${telemetry.tt_hits.toLocaleString("en-US")}`, highlight: false });
  }
  if (Number.isInteger(telemetry.simulations)) {
    items.push({ label: `模拟 ${telemetry.simulations.toLocaleString("en-US")} 次`, highlight: false });
  }
  if (Number.isInteger(telemetry.elapsed_ms)) {
    items.push({ label: `${telemetry.elapsed_ms} ms`, highlight: false });
  }
  return items;
}
