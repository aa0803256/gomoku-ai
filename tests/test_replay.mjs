import assert from "node:assert/strict";
import test from "node:test";

const record = {
  initial_moves: [{ x: 4, y: 7 }, { x: 5, y: 6 }, { x: 5, y: 7 }],
  moves: [
    { x: 7, y: 3, color: 2 }, { x: 6, y: 7, color: 1 },
    { x: 1, y: 2, color: 2 }, { x: 7, y: 7, color: 1 },
    { x: 1, y: 3, color: 2 }, { x: 8, y: 7, color: 1 },
  ],
  result: { outcome: "BLACK_WIN", winning_line: [[4, 7], [5, 7], [6, 7], [7, 7], [8, 7]] },
};

test("step zero displays the alternating opening at row y, column x", async () => {
  const { replayPosition } = await import("../gomoku/static/replay.mjs");
  const start = replayPosition(record, 0);
  assert.equal(start.board[7][4], 1);
  assert.equal(start.board[6][5], 2);
  assert.equal(start.board[7][5], 1);
  assert.equal(start.board[4][7], 0);
  assert.equal(start.board[3][7], 0);
  assert.deepEqual(start.lastMove, { x: 5, y: 7, color: 1 });
  assert.equal(start.result, null);
});

test("scrubbing applies only the selected formal moves and shows the result at the end", async () => {
  const { replayPosition } = await import("../gomoku/static/replay.mjs");
  const middle = replayPosition(record, 1);
  const end = replayPosition(record, 6);
  assert.deepEqual(middle.lastMove, { x: 7, y: 3, color: 2 });
  assert.equal(middle.board[3][7], 2);
  assert.equal(middle.board[7][8], 0);
  assert.equal(middle.result, null);
  assert.equal(end.board[7][8], 1);
  assert.equal(end.result, record.result);
  assert.equal(replayPosition(record, 0).board[7][8], 0);
});
