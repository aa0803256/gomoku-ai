import { boardInset, boardStep, columns } from '../../../gomoku/static/board.mjs';
import type { View } from './playback';
import type { Point } from './protocol';

const SIZE = 600;
const xAt = (index: number) => boardInset + index * boardStep;
const RADIUS = boardStep * .44;

export function paintBoard(canvas: HTMLCanvasElement, view: View | null, numbers: boolean, arrival = 1, victory = 1,
  preview?: Point & { white: boolean }, human = false, pointFeedback = 1) {
  const ctx = canvas.getContext('2d');
  const width = canvas.clientWidth;
  if (!ctx || !width) return;
  const pixels = Math.round(width * Math.min(devicePixelRatio || 1, 3));
  if (pixels !== canvas.width || pixels !== canvas.height) canvas.width = canvas.height = pixels;
  // Canvas shadows are in device pixels, independently of the drawing transform.
  const scale = pixels / SIZE;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, SIZE, SIZE);

  const end = xAt(14);
  ctx.beginPath();
  for (let i = 0; i < 15; i++) {
    const line = xAt(i);
    ctx.moveTo(line, boardInset); ctx.lineTo(line, end);
    ctx.moveTo(boardInset, line); ctx.lineTo(end, line);
  }
  ctx.strokeStyle = '#392316';
  ctx.lineWidth = 1.24;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#2c1a11';
  ctx.font = '600 17px Georgia, serif';
  for (let i = 0; i < 15; i++) {
    const point = xAt(i);
    ctx.fillText(columns[i], point, 18);
    ctx.fillText(columns[i], point, 583);
    ctx.fillText(String(i + 1), 15, point);
    ctx.fillText(String(i + 1), 585, point);
  }
  for (const [x, y] of [[3, 3], [11, 3], [7, 7], [3, 11], [11, 11]]) {
    ctx.beginPath();
    ctx.arc(xAt(x), xAt(y), 2.9, 0, Math.PI * 2);
    ctx.fill();
  }
  if (!view) return;

  const last = view.lastMove;
  for (let row = 0; row < 15; row++) {
    for (let column = 0; column < 15; column++) {
      const color = view.board[row][column];
      if (!color) continue;
      const recent = last?.x === column && last.y === row;
      const settling = recent ? 1 - arrival : 0;
      const x = xAt(column);
      const y = xAt(row) - settling * 5;
      const r = RADIUS * (1 + settling * (human ? .08 : .15));
      const black = color === 1;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.shadowColor = 'rgba(38,20,9,.62)';
      ctx.shadowOffsetY = (3 + settling * 5) * scale;
      ctx.shadowOffsetX = 1.5 * scale;
      ctx.shadowBlur = (4.5 + settling * 5) * scale;
      const tone = ctx.createRadialGradient(x - r * .4, y - r * .55, r * .05, x + r * .2, y + r * .25, r * 1.37);
      tone.addColorStop(0, black ? '#89938f' : '#fffef8');
      tone.addColorStop(.26, black ? '#313634' : '#faf6ed');
      tone.addColorStop(.6, black ? '#1a1b18' : '#dfd6c6');
      tone.addColorStop(1, black ? '#070907' : '#978b79');
      ctx.fillStyle = tone;
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = black ? '#ffffff35' : '#fff9ebaf';
      ctx.lineWidth = .85;
      ctx.stroke();
      if (numbers) {
        ctx.fillStyle = black ? '#f3eee2' : '#32281d';
        ctx.font = '600 13px ui-monospace, Consolas, monospace';
        ctx.fillText(view.moveNumbers[row][column] ? String(view.moveNumbers[row][column]) : '·', x, y + 1);
      }
    }
  }

  if (last) {
    const x = xAt(last.x), y = xAt(last.y);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, RADIUS + 3.2 + Math.max(0, 1 - arrival) * 5, 0, Math.PI * 2);
    const highlight = human || view.result ? '#f7c570' : '#95e4ad';
    ctx.strokeStyle = highlight;
    ctx.shadowColor = highlight;
    ctx.shadowBlur = 5 * scale;
    ctx.globalAlpha = .77 + .23 * Math.min(1, arrival);
    ctx.lineWidth = 2;
    ctx.stroke();
    if (human && pointFeedback < 1) {
      ctx.beginPath();
      ctx.arc(x, y, RADIUS + 4 + pointFeedback * 11, 0, Math.PI * 2);
      ctx.globalAlpha = .65 * (1 - pointFeedback);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (preview && view.board[preview.y]?.[preview.x] === 0) {
    const x = xAt(preview.x), y = xAt(preview.y), edge = RADIUS + 4;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, RADIUS, 0, Math.PI * 2);
    const ghost = ctx.createRadialGradient(x - 5, y - 6, 1, x, y, RADIUS);
    ghost.addColorStop(0, preview.white ? '#fffef9df' : '#6e7772cf');
    ghost.addColorStop(1, preview.white ? '#ede2d3b0' : '#151911b8');
    ctx.fillStyle = ghost;
    ctx.fill();
    ctx.strokeStyle = preview.white ? '#4a3826' : '#fff6d1';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
      ctx.moveTo(x + dx * edge, y + dy * (edge - 6));
      ctx.lineTo(x + dx * edge, y + dy * edge);
      ctx.lineTo(x + dx * (edge - 6), y + dy * edge);
    }
    ctx.stroke();
    ctx.restore();
  }

  const line = view.result?.winning_line;
  if (view.result?.reason !== 'FIVE' || !line || line.length < 5 || victory <= 0) return;
  const start = line[0], target = line[line.length - 1];
  const x = xAt(start.x), y = xAt(start.y);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + (xAt(target.x) - x) * victory, y + (xAt(target.y) - y) * victory);
  ctx.lineCap = 'round';
  ctx.lineWidth = 3.6;
  ctx.strokeStyle = '#ffcf6f';
  ctx.shadowColor = '#9b601b';
  ctx.shadowBlur = 5 * scale;
  ctx.stroke();
  ctx.restore();
}
