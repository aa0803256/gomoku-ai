import { BOARD_SIZE } from "./replay.mjs";
export const columns = "ABCDEFGHIJKLMNO";
export const boardInset = 36;
export const boardStep = (600 - 2 * boardInset) / (BOARD_SIZE - 1);

export function drawBoard(canvas, board, lastMove, winningLine, moveNumbers,
                          { showMoveNumbers, hoverMove, humanColor, candidates = [], weights = [],
                            ranks = true, candidateRanks = [], threats = [], preview = [] } = {}) {
  const context = canvas.getContext("2d");
  if (!context || !canvas.clientWidth) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const size = Math.round(canvas.clientWidth * dpr);
  if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
  // Draw on a logical 600-unit canvas across display sizes and device pixel ratios.
  context.setTransform(size / 600, 0, 0, size / 600, 0, 0);
  context.clearRect(0, 0, 600, 600);
  const inset = boardInset;
  const step = boardStep;
  const point = (index) => inset + index * step;
  const end = point(BOARD_SIZE - 1);

  context.beginPath();
  for (let index = 0; index < BOARD_SIZE; index += 1) {
    const line = point(index);
    context.moveTo(inset, line);
    context.lineTo(end, line);
    context.moveTo(line, inset);
    context.lineTo(line, end);
  }
  context.lineWidth = 1.18;
  context.strokeStyle = "#654526";
  context.stroke();
  context.strokeRect(inset, inset, end - inset, end - inset);
  context.fillStyle = "#52361f";
  context.font = "600 15px system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  for (let index = 0; index < BOARD_SIZE; index += 1) {
    context.fillText(columns[index], point(index), 17);
    context.fillText(columns[index], point(index), 584);
    context.fillText(String(index + 1), 16, point(index));
    context.fillText(String(index + 1), 584, point(index));
  }
  for (const [x, y] of [[3, 3], [11, 3], [7, 7], [3, 11], [11, 11]]) {
    context.beginPath();
    context.arc(point(x), point(y), 3, 0, Math.PI * 2);
    context.fill();
  }

  candidates.forEach(([x,y], i) => {
    if (board[y][x]) return;
    const cx=point(x), cy=point(y);
    context.save();
    if (weights[i]!=null) {
      const glow=context.createRadialGradient(cx,cy,0,cx,cy,22);
      glow.addColorStop(0,"rgba(255,110,0,"+(.15+.8*weights[i])+")");
      glow.addColorStop(1,"rgba(255,110,0,0)");
      context.fillStyle=glow;
      context.fillRect(cx-22,cy-22,44,44);
    }
    if (ranks) {
      context.beginPath();
      context.arc(cx,cy,i===0?15:11,0,Math.PI*2);
      context.fillStyle=i===0?"#acd4a2cf":"#ffd297d9";
      context.fill();
      context.strokeStyle=i===0?"#145637":"#a44b11";
      context.lineWidth=i===0?3:1.8;
      context.stroke();
      context.fillStyle=i===0?"#123d26":"#803605";
      context.font="bold 13px system-ui";
      context.fillText(candidateRanks[i] ?? String(i+1),cx,cy);
    }
    context.restore();
  });
  context.save();
  context.setLineDash([5,3]);
  context.strokeStyle="#b32229";
  context.lineWidth=3;
  for (const [x,y] of threats) if (!board[y][x]) context.strokeRect(point(x)-13,point(y)-13,26,26);
  context.restore();
  const radius = step * .415;
  for (let y = 0; y < BOARD_SIZE; y += 1) {
    for (let x = 0; x < BOARD_SIZE; x += 1) {
      const color = board[y]?.[x];
      if (color !== 1 && color !== 2) continue;
      const cx = point(x);
      const cy = point(y);
      const tint = context.createRadialGradient(cx - 4, cy - 5, 1, cx, cy, radius);
      tint.addColorStop(0, color === 1 ? "#656067" : "#fffef6");
      tint.addColorStop(.58, color === 1 ? "#28272c" : "#eae4d6");
      tint.addColorStop(1, color === 1 ? "#131215" : "#c5bbaa");
      context.save();
      context.beginPath();
      context.arc(cx, cy, radius, 0, Math.PI * 2);
      if (preview.some(([px,py])=>px===x && py===y)) {
        context.globalAlpha=.65;
        context.setLineDash([4,3]);
        context.strokeStyle="#006e66";
        context.lineWidth=3;
        context.stroke();
      }
      context.shadowColor = "#32190680";
      context.shadowBlur = 3 * dpr;
      context.shadowOffsetY = 2 * dpr;
      context.fillStyle = tint;
      context.fill();
      context.restore();
      const num = showMoveNumbers ? moveNumbers?.[y]?.[x] : 0;
      if (num > 0) {
        context.fillStyle = color === 1 ? "#f3efe4" : "#231a12";
        context.font = `700 ${num >= 100 ? "10.5px" : "12px"} system-ui, sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(String(num), cx, cy + 0.5);
      }
    }
  }

  if (hoverMove && board[hoverMove.y]?.[hoverMove.x] === 0) {

    const cx = point(hoverMove.x);
    const cy = point(hoverMove.y);
    context.save();
    context.globalAlpha = 0.42;
    context.beginPath();
    context.arc(cx, cy, radius, 0, Math.PI * 2);
    context.fillStyle = humanColor === 1 ? "#1c1b20" : "#f7f3e8";
    context.fill();
    context.lineWidth = 1.5;
    context.strokeStyle = humanColor === 1 ? "#d4d0c5" : "#4a331d";
    context.stroke();
    context.restore();
  }

  if (winningLine?.length > 1) {
    const [first, last] = [winningLine[0], winningLine.at(-1)].map((move) => Array.isArray(move) ? move : [move.x, move.y]);
    context.beginPath();
    context.moveTo(point(first[0]), point(first[1]));
    context.lineTo(point(last[0]), point(last[1]));
    context.lineCap = "round";
    context.lineWidth = 6;
    context.strokeStyle = "#123d2e";
    context.stroke();
    context.lineWidth = 3;
    context.strokeStyle = "#b5f2cd";
    context.stroke();
  }
  if (lastMove && !preview.length) {
    const markerRadius = showMoveNumbers && moveNumbers?.[lastMove.y]?.[lastMove.x] ? radius * 0.86 : 6;
    context.beginPath();
    context.arc(point(lastMove.x), point(lastMove.y), markerRadius, 0, Math.PI * 2);
    context.lineWidth = markerRadius > 7 ? 3.2 : 4;
    context.strokeStyle = "#4b1f16";
    context.stroke();
    context.lineWidth = markerRadius > 7 ? 1.6 : 2;
    context.strokeStyle = "#ffc5a7";
    context.stroke();
  }
}
