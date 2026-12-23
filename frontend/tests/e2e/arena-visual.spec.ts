import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { WebSocketRoute } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });

const fixture = JSON.parse(await readFile(new URL('../fixtures/arena-p2b.json', import.meta.url), 'utf8')) as {
  black: string; white: string; moves: string[];
};
const players = [fixture.black, fixture.white, 'Alpha-Beta'].map((name, index) => ({
  name, player_id: String(index + 1).repeat(32), algo_tag: name.toLowerCase().replace('-', ''), online: true,
}));
const moves = fixture.moves.map((point, index) => ({
  x: point.charCodeAt(0) - 65, y: Number(point.slice(1)) - 1, color: (index % 2) + 1, turn: index + 1,
}));
const result = {
  outcome: 'BLACK_WIN', reason: 'FIVE', winning_line: [5, 6, 7, 8, 9].map(x => ({ x, y: 5 })),
};
const id = (index: number) => (index + 5).toString(16).repeat(32);
const pairs = [[0, 1], [1, 0], [0, 2], [2, 0], [1, 2], [2, 1]];

function snapshot(revision: number, step: number, offset: number, next = false) {
  const finished = step === moves.length;
  const board = Array.from({ length: 15 }, () => Array<number>(15).fill(0));
  const all = next ? [] : moves.slice(0, step);
  for (const { x, y, color } of all) board[y][x] = color;
  const fixtures = pairs.map(([black, white], index) => ({
    game_id: id(index), sequence: index + 1, black_id: players[black].player_id, white_id: players[white].player_id,
    opening_id: 'empty', phase: index === 0 ? (finished ? 'FINISHED' : 'WAIT_MOVE') : next && index === 1 ? 'WAIT_MOVE' : 'QUEUED',
    result: index === 0 && finished ? result : null, record_saved: index === 0 && finished,
  }));
  const game = fixtures[next ? 1 : 0];
  return {
    type: 'SNAPSHOT', revision, players, save_error: null,
    tournament: { tournament_id: 'f'.repeat(32), created_at: '2026-12-17', status: 'RUNNING', players, timeout_ms: 2000, fixtures, openings: [] },
    game: { ...game, offset: next ? 0 : offset, initial_moves: [], moves: all.slice(next ? 0 : offset),
      turn: next ? 1 : finished ? null : step + 1,
      current_player_id: next ? game.black_id : finished ? null : players[step % 2].player_id,
      remaining_ms: 2000, board_state: board },
  };
}

test('P2b visual fixture checks exact moves, frozen telemetry, no spoilers and stable geometry', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws/live', route => {
    socket = route;
    route.send(JSON.stringify(snapshot(1, 18, 0)));
  });
  await page.goto('/arena');
  await page.evaluate(() => document.fonts.ready);
  const board = page.getByTestId('arena-board');
  const latest = page.getByTestId('arena-last');
  const white = page.getByRole('region', { name: '白方决策' });
  const bounds = () => board.boundingBox();
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), scale: 'device' });
  await expect(board).toHaveAttribute('data-step', '18');
  await expect(latest).toContainText('白 L6');
  await expect(white).toContainText('L6');
  await expect(white).not.toContainText('ms');
  await expect(page.getByLabel('MCTS 根节点访问分布')).toHaveCount(0);
  const position = await board.getAttribute('data-position');
  const initial = await bounds();
  await shot('01-live-fixture');

  await page.getByRole('button', { name: '暂停', exact: true }).click();
  socket!.send(JSON.stringify(snapshot(2, 24, 18)));
  await expect(page.getByTestId('arena-cursor')).toContainText('待播 6 手');
  await expect(board).toHaveAttribute('data-position', position!);
  await expect(white).toContainText('L6');
  expect(await bounds()).toEqual(initial);
  await shot('02-paused-fixture');

  socket!.send(JSON.stringify(snapshot(3, 42, 24)));
  await expect(page.getByTestId('arena-cursor')).toContainText('待播 24 手');
  await page.getByRole('button', { name: '追上实况' }).click();
  await expect(board).toHaveAttribute('data-step', '42');
  await expect(latest).toContainText('白 G4');
  await expect(page.getByTestId('arena-result')).toHaveCount(0);
  socket!.send(JSON.stringify(snapshot(4, 43, 42)));
  await expect(board).toHaveAttribute('data-step', '43');
  await expect(board).toHaveAttribute('data-win-line', 'F6 G6 H6 I6 J6');
  await expect(page.getByTestId('arena-result')).toHaveText('黑方胜');
  await expect(page.getByRole('region', { name: '黑方决策' })).toContainText('J6');
  await expect(white).toContainText('G4');
  await expect(page.getByRole('link', { name: '复盘本局' })).toHaveAttribute('href', '/replay?game=' + id(0) + '&step=43');
  expect(await bounds()).toEqual(initial);
  await page.waitForTimeout(450);
  await shot('03-finished-fixture');
  const fullscreen = page.getByRole('button', { name: '全屏观战' });
  if (await fullscreen.isVisible()) {
    await fullscreen.click();
    await expect(page.getByRole('button', { name: '退出全屏' })).toBeVisible();
    await page.getByRole('button', { name: '退出全屏' }).click();
    await expect(fullscreen).toBeVisible();
  }

  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(board).toBeInViewport({ ratio: .98 });
    await expect(page.getByRole('button', { name: '单步' })).toBeInViewport({ ratio: .98 });
    await expect(page.getByRole('link', { name: '复盘本局' })).toBeInViewport({ ratio: .98 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot('finished-fixture-' + width);
  }

  // A fresh paused viewer must not see either a terminal outcome or the next fixture prematurely.
  await page.reload();
  await expect(board).toHaveAttribute('data-step', '18');
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  socket!.send(JSON.stringify(snapshot(5, 43, 18)));
  socket!.send(JSON.stringify(snapshot(6, 43, 0, true)));
  await expect(page.getByTestId('arena-cursor')).toContainText('待播 25 手');
  await expect(page.getByTestId('arena-live-fixture')).toContainText('第 1 场');
  await expect(board).toHaveAttribute('data-game', id(0));
  await expect(board).toHaveAttribute('data-step', '18');
  await expect(page.getByTestId('arena-result')).toHaveCount(0);
  await expect(page.getByText('黑方胜', { exact: true })).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(board).toHaveAttribute('data-step', '18');
  const resignation = snapshot(7, 18, 18);
  resignation.game.phase = 'FINISHED';
  resignation.game.result = { outcome: 'BLACK_WIN', reason: 'RESIGN', winning_line: [] };
  resignation.game.current_player_id = null;
  socket!.send(JSON.stringify(resignation));
  await expect(page.getByTestId('arena-result')).toHaveText('黑方胜');
  await expect(board).not.toHaveAttribute('data-win-line');
  await expect(page.getByText('认输', { exact: true })).toBeVisible();
});
