import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { recordArena } from './arenaRecording';

type Probe = {
  sockets: Set<WebSocket>;
  opened: number;
  maxSockets: number;
  gpuReleased: number;
  boardDraws: number;
  threeContexts: number;
};
type Move = { x: number; y: number; color: number };
type Record = {
  initial_moves: Omit<Move, 'color'>[]; moves: Move[]; final_board: number[][];
  result: { outcome: string; reason: string };
};
const viewports = [
  { width: 1920, height: 1080 }, { width: 1440, height: 900 },
  { width: 1366, height: 768 }, { width: 390, height: 844 },
];

declare global { interface Window { arenaProbe: Probe } }

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    const data: Probe = { sockets: new Set(), opened: 0, maxSockets: 0, gpuReleased: 0, boardDraws: 0, threeContexts: 0 };
    Object.assign(window, { arenaProbe: data });
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!String(url).includes('/ws/live')) return;
        data.opened++;
        data.sockets.add(this);
        data.maxSockets = Math.max(data.maxSockets, data.sockets.size);
        this.addEventListener('close', () => data.sockets.delete(this));
      }
    };
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.closest('[data-testid="arena-board"]')) data.boardDraws++;
      return clear.apply(this, args);
    };
    const getContext = HTMLCanvasElement.prototype.getContext;
    const initialized = new WeakSet<HTMLCanvasElement>();
    HTMLCanvasElement.prototype.getContext = (function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = Reflect.apply(getContext, this, [type, options]);
      if (type === 'webgl2' && context && !initialized.has(this)) {
        initialized.add(this);
        data.threeContexts++;
        const gl = context as WebGL2RenderingContext;
        const extension = gl.getExtension('WEBGL_lose_context');
        if (extension) {
          const lose = extension.loseContext.bind(extension);
          extension.loseContext = () => { data.gpuReleased++; lose(); };
        }
      }
      return context;
    }) as typeof getContext;
  });
}

function boardFingerprint(record: Record) {
  const grid = Array.from({ length: 15 }, () => Array<number>(15).fill(0));
  record.initial_moves.forEach((move, index) => { grid[move.y][move.x] = (index % 2) + 1; });
  for (const move of record.moves) grid[move.y][move.x] = move.color;
  expect(grid).toEqual(record.final_board);
  return grid.flat().join('');
}

test.use({ deviceScaleFactor: 2 });

test('isolated real tournament, responsive arena and route lifecycle', async ({ page, context, request }, testInfo) => {
  const backend = testInfo.config.metadata.backendUrl as string;
  await installProbe(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' });
  const board = page.getByTestId('arena-board');
  const cursor = page.getByTestId('arena-cursor');

  await page.goto('/arena');
  await expect(page.getByText('实况已连接')).toBeVisible();
  await expect(page.getByText('暂无赛事', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '在线选手' }).getByText('Alpha-Beta')).toBeVisible();
  await expect(page.getByText('等待棋手入局')).toBeVisible();
  await expect(page.getByRole('region', { name: '黑方决策' })).toHaveCount(0);
  for (const size of viewports) {
    await page.setViewportSize(size);
    await expect(board).toBeInViewport({ ratio: .98 });
    await expect(page.getByRole('button', { name: '单步' })).toBeInViewport({ ratio: .98 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(`idle-${size.width}`);
  }
  await page.setViewportSize(viewports[1]);

  // Re-enter using the actual navigation links. No network fixtures are served here.
  for (let i = 0; i < 3; i++) {
    await page.getByRole('link', { name: '首页', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.arenaProbe.sockets.size)).toBe(0);
    await expect(page.locator('[data-renderer="webgl"], [data-renderer="canvas"]')).toBeVisible();
    await page.getByRole('link', { name: '竞技场', exact: true }).click();
    await expect(page.getByText('实况已连接')).toBeVisible();
  }
  const routeCounts = await page.evaluate(() => {
    const { opened, maxSockets, gpuReleased, threeContexts } = window.arenaProbe;
    return { opened, maxSockets, gpuReleased, threeContexts };
  });
  expect(routeCounts.opened).toBe(4);
  expect(routeCounts.maxSockets).toBe(1);
  expect(routeCounts.gpuReleased).toBe(routeCounts.threeContexts);

  let playerIds: string[] = [];
  await expect.poll(async () => {
    const result = await (await request.get(`${backend}/api/players`)).json();
    playerIds = result.filter((player: { online: boolean }) => player.online).map((player: { player_id: string }) => player.player_id);
    return playerIds.length;
  }).toBe(3);
  const video = process.env.GOMOKU_ARENA_VIDEO === '1'
    ? await recordArena(page, testInfo.outputDir) : undefined;
  const create = await request.post(`${backend}/api/tournaments`, {
    data: { player_ids: playerIds, opening_ids: ['balanced'], timeout_ms: 450, base_seed: 41 },
  });
  expect(create.status()).toBe(201);
  const created = await create.json();
  const detail = () => request.get(`${backend}/api/tournaments/${created.tournament_id}`).then(response => response.json());

  await expect(page.getByTestId('arena-match-status')).toHaveText('进行中');
  await expect(board).toHaveAttribute('data-game', /[0-9a-f]{32}/);
  await page.getByRole('combobox', { name: '播放倍速' }).selectOption('4');
  await expect.poll(async () => Number(await board.getAttribute('data-step')), { timeout: 20_000 }).toBeGreaterThanOrEqual(12);
  await page.getByRole('combobox', { name: '播放倍速' }).selectOption('0.5');
  await expect(page.getByRole('combobox', { name: '播放倍速' })).toHaveValue('0.5');
  await shot('running-1440');
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  const held = Number(await board.getAttribute('data-step'));
  const heldGame = await board.getAttribute('data-game');
  const before = await page.evaluate(() => window.arenaProbe.boardDraws);
  await expect(cursor).toContainText(/待播 [1-9]/);
  await expect(board).toHaveAttribute('data-step', String(held));
  await expect(board).toHaveAttribute('data-game', heldGame!);
  const after = await page.evaluate(() => window.arenaProbe.boardDraws);
  expect(after).toBe(before);
  await shot('paused-1440');
  await page.getByRole('button', { name: '单步' }).click();
  await expect(board).toHaveAttribute('data-step', String(held + 1));
  await shot('step-1440');

  const alreadySaved = (await detail()).fixtures.filter((fixture: { record_saved: boolean }) => fixture.record_saved).length;
  await context.setOffline(true);
  await page.evaluate(() => { for (const socket of window.arenaProbe.sockets) socket.close(); });
  await expect(page.getByText('连接中断 · 正在重连')).toBeVisible();
  await shot('offline-1440');
  if (video) {
    await page.waitForTimeout(900);
    video.pause();
  }
  // When fixtures remain, the live judge continues while the browser is offline.
  await expect.poll(async () => {
    const event = await detail();
    return event.fixtures.filter((fixture: { record_saved: boolean }) => fixture.record_saved).length;
  }, { timeout: 90_000 }).toBeGreaterThanOrEqual(Math.min(alreadySaved + 1, 6));
  await context.setOffline(false);
  await expect(page.getByText('实况已连接')).toBeVisible({ timeout: 20_000 });
  video?.resume();
  await expect(board).toHaveAttribute('data-game', heldGame!);
  await expect(board).toHaveAttribute('data-step', String(held + 1));
  await shot('reconnected-1440');
  await page.getByRole('button', { name: '追上实况' }).click();
  await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
  const liveMode = page.getByRole('checkbox', { name: '实时', exact: true });
  await liveMode.press('Space');
  await expect(liveMode).toBeChecked();
  const numbers = page.getByRole('checkbox', { name: '显示手数' });
  await numbers.press('Space');
  await expect(numbers).toBeChecked();
  const frameTimes = await page.evaluate(() => new Promise<number[]>(resolve => {
    const samples: number[] = [];
    let previous = 0;
    function frame(now: number) {
      if (previous) samples.push(now - previous);
      previous = now;
      if (samples.length < 90) requestAnimationFrame(frame);
      else resolve(samples);
    }
    requestAnimationFrame(frame);
  }));
  video?.pause();
  await expect.poll(async () => (await detail()).status, { timeout: 110_000 }).toBe('COMPLETED');
  video?.resume();
  await expect(page.getByTestId('arena-match-status')).toHaveText('本局结束');
  await expect(page.getByTestId('arena-result')).toBeVisible();
  const tournament = await detail();
  expect(tournament.fixtures).toHaveLength(6);
  expect(new Set(tournament.fixtures.map((fixture: { black_id: string; white_id: string }) => `${fixture.black_id}/${fixture.white_id}`)).size).toBe(6);
  await expect(board).toHaveAttribute('data-game', tournament.fixtures[5].game_id);
  const replay = page.getByRole('link', { name: '复盘本局' });
  await expect(replay).toBeInViewport({ ratio: .98 });
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2)).toBe(true);
  await expect(replay).toHaveAttribute('href', new RegExp(tournament.fixtures[5].game_id));
  const replayPage = await request.get(new URL((await replay.getAttribute('href'))!, page.url()).href);
  expect(replayPage.ok()).toBe(true);
  await shot('finished-1440');
  await video?.finish();
  await replay.click();
  await expect(page.getByRole('heading', { name: '复盘实验室' })).toBeVisible();
  await expect(board).toHaveAttribute('data-game', tournament.fixtures[5].game_id);
  await expect(board).toHaveAttribute('data-result', tournament.fixtures[5].result.outcome);
  await page.goBack();

  await expect(page.getByLabel('查看赛事').locator(`option[value="${created.tournament_id}"]`)).toHaveCount(1);
  await page.getByLabel('查看赛事').selectOption(created.tournament_id);
  const verification = [];
  for (const fixture of tournament.fixtures) {
    expect(fixture.record_saved).toBe(true);
    const response = await request.get(`${backend}/api/games/${fixture.game_id}`);
    expect(response.ok()).toBe(true);
    const record: Record = await response.json();
    await page.getByRole('button', { name: new RegExp(`查看第 ${fixture.sequence} 场终盘`) }).click();
    await expect(board).toHaveAttribute('data-game', fixture.game_id);
    await expect(board).toHaveAttribute('data-step', String(record.moves.length));
    await expect(board).toHaveAttribute('data-result', record.result.outcome);
    await expect(board).toHaveAttribute('data-position', boardFingerprint(record));
    verification.push({ sequence: fixture.sequence, gameId: fixture.game_id, opening: record.initial_moves.length, moves: record.moves.length, ...record.result });
  }
  await expect(page.getByText('赛事存档', { exact: true })).toBeVisible();
  await shot('archive-1440');
  for (const size of viewports.filter(size => size.width !== 1440)) {
    await page.setViewportSize(size);
    await expect(board).toBeInViewport({ ratio: .98 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const lineup = page.getByTestId('arena-versus');
    await expect(lineup).toContainText('Alpha-Beta');
    await expect.poll(() => lineup.evaluate(row => [...row.querySelectorAll('[data-seat] span')].every(name => {
      const text = name.getBoundingClientRect(), seat = name.parentElement!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(name);
      return range.getClientRects().length === 1 && text.left >= seat.left - 1 && text.right <= seat.right + 1;
    }))).toBe(true);
    if (size.width >= 1366) {
      await expect(page.getByRole('link', { name: '复盘本局' })).toBeInViewport({ ratio: .98 });
      expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2)).toBe(true);
    }
    await shot(`finished-${size.width}`);
  }
  const historical = (await (await request.get(`${backend}/api/tournaments`)).json()).find(
    (item: { tournament_id: string; source?: string; completed_count: number }) => item.source && item.completed_count > 0,
  );
  expect(historical).toBeTruthy();
  await page.getByText('赛程与成绩', { exact: true }).click();
  await page.getByLabel('查看赛事').selectOption(historical.tournament_id);
  const prior = await (await request.get(`${backend}/api/tournaments/${historical.tournament_id}`)).json();
  const priorFixture = prior.fixtures.findLast((fixture: { record_saved: boolean }) => fixture.record_saved);
  await expect(board).toHaveAttribute('data-game', priorFixture.game_id);
  await expect(page.getByLabel('存档操作')).toHaveCount(0);
  await shot('historical-switch-390');
  await page.getByLabel('查看赛事').selectOption('');
  await expect(page.getByTestId('arena-match-status')).toHaveText('本局结束');

  const ordered = [...frameTimes].sort((a, b) => a - b);
  const report = {
    dataDirectory: testInfo.config.metadata.data, tournamentId: created.tournament_id,
    matches: verification, routeCounts,
    pausedCanvasDraws: after - before, disconnectedAfterSavedFixtures: alreadySaved,
    frameIntervals: frameTimes.length,
    meanFps: 1000 * frameTimes.length / frameTimes.reduce((a, b) => a + b),
    p95FrameMs: ordered[Math.ceil(ordered.length * .95) - 1],
    pageErrors: errors,
  };
  await writeFile(testInfo.outputPath('arena-verification.json'), JSON.stringify(report, null, 2));
  await testInfo.attach('arena-verification', { path: testInfo.outputPath('arena-verification.json'), contentType: 'application/json' });
  expect(errors).toEqual([]);
});
