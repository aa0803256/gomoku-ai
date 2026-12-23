import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page, TestInfo, WebSocketRoute } from '@playwright/test';
import { recordArena } from './arenaRecording';
import type { Tournament } from '../../src/arena/protocol';

const sizes = [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 390, height: 844 }];
const createPath = '**/api/human-games';
test.use({ deviceScaleFactor: 2 });

async function shots(page: Page, info: TestInfo, name: string) {
  for (const size of sizes) {
    await page.setViewportSize(size);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const board = page.getByRole('group', { name: '人机棋盘' });
    if (name !== 'setup') await expect(board).toBeInViewport({ ratio: .97 });
    if (size.width >= 1366 && name !== 'setup') await expect(page.getByRole('button', { name: '显示手数' })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`${name}-${size.width}.png`), fullPage: size.width === 390 && name !== 'setup' });
  }
  await page.setViewportSize(sizes[0]);
}

async function point(page: Page, x: number, y: number) {
  const r = (await page.getByRole('group', { name: '人机棋盘' }).boundingBox())!;
  return [r.x + r.width * (.06 + x * .88 / 14), r.y + r.height * (.06 + y * .88 / 14)] as const;
}

test('P3 real judge, colors, move lock, recovery, save and replay', async ({ page, context, request }, info) => {
  const backend = info.config.metadata.backendUrl as string;
  const data = resolve('..', String(info.config.metadata.data));
  expect(data.startsWith(resolve('..', '.test-data-frontend') + sep)).toBe(true);
  const path = resolve(data, 'games');
  await mkdir(path, { recursive: true });
  const status = page.getByTestId('play-status');
  const board = page.getByTestId('arena-board');
  const canvas = page.getByRole('group', { name: '人机棋盘' });
  const setup = page.getByRole('dialog', { name: '选择对手' });
  const color = (name: string) => setup.getByRole('radio', { name, exact: true });
  const submit = setup.getByRole('button', { name: /开始对战/ });
  const errors: string[] = [];
  const payloads: unknown[] = [];
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const close = () => this.close();
        window.addEventListener('p3-test-offline', close, { once: true });
        this.addEventListener('close', () => window.removeEventListener('p3-test-offline', close), { once: true });
      }
    };
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (req.method() === 'POST' && req.url().includes('/human-games')) payloads.push(req.postDataJSON()); });
  await page.goto('/play');
  await expect(color('执黑')).toBeChecked();
  await expect(setup.getByRole('button', { name: '关闭' })).toBeFocused();
  await page.keyboard.press('Escape');
  const launch = page.getByRole('button', { name: '选择对手' });
  await expect(launch).toBeFocused();
  await launch.click();
  await color('Alpha-Beta').check();
  await shots(page, info, 'setup');

  // Exercise the referee's error and retain the user's actual form choices.
  await page.route(createPath, async route => {
    await route.fulfill({ response: await route.fetch({ postData: { ...route.request().postDataJSON(), color: 'invalid' } }) });
  }, { times: 1 });
  await submit.click();
  await expect(setup.getByRole('alert')).toContainText('在线算法对手');
  await expect(color('Alpha-Beta')).toBeChecked();

  let brokenSave: string | undefined;
  let black!: Tournament;
  try {
    await page.route(createPath, async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      black = await response.json();
      const id = black.fixtures[0].game_id;
      expect(id).toMatch(/^[a-f0-9]{32}$/);
      const target = resolve(path, id + '.json');
      await mkdir(target);
      brokenSave = target;
      // Drop the HTTP response after the real judge has created the game.
      await route.abort();
    }, { times: 1 });
    await submit.dblclick();
    await expect(setup).toBeHidden();
    await expect(status).toHaveText('轮到你');
    await expect(board).toHaveAttribute('data-step', '0');
    await expect(page.getByRole('button', { name: '落子音效' })).toHaveAttribute('aria-pressed', 'false');
    const outside = (await canvas.boundingBox())!;
    await page.mouse.click(outside.x + 1, outside.y + 1);
    expect(payloads).toHaveLength(2);
    await page.mouse.move(...await point(page, 7, 7));
    await expect(page.locator('#play-board-cursor')).toHaveAttribute('data-preview', 'H8');
    await expect(board).toHaveAttribute('data-step', '0');
    await page.route('**/api/human-games/*/move', async route => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, { times: 1 });
    await page.mouse.dblclick(...await point(page, 7, 7));
    await expect(board).toHaveAttribute('data-step', '2');
    await expect(status).toHaveText('轮到你');
    expect(payloads[2]).toEqual({ x: 7, y: 7, turn: 1 });
    expect(payloads).toHaveLength(3);
    await page.mouse.click(...await point(page, 7, 7));
    expect(payloads).toHaveLength(3);
    await shots(page, info, 'play');
    const fullscreen = page.getByRole('button', { name: '全屏棋盘' });
    if (await fullscreen.isVisible()) {
      await fullscreen.click();
      await page.getByRole('button', { name: '退出全屏' }).click();
      await expect(fullscreen).toBeVisible();
    }

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('p3-test-offline')));
    await expect(page.getByText('连接中断 · 正在重连')).toBeVisible();
    await expect(canvas).toHaveAttribute('aria-disabled', 'true');
    await page.mouse.click(...await point(page, 0, 0));
    expect(payloads).toHaveLength(3);
    await context.setOffline(false);
    await expect(status).toHaveText('轮到你', { timeout: 18_000 });
    await expect(board).toHaveAttribute('data-step', '2');
    await page.getByRole('link', { name: '竞技场', exact: true }).click();
    await page.getByRole('link', { name: '人机对战', exact: true }).click();
    await expect(board).toHaveAttribute('data-game', black.fixtures[0].game_id);
    await expect(board).toHaveAttribute('data-step', '2');
    const resign = page.getByRole('dialog', { name: '确认认输' });
    await page.getByRole('button', { name: '认输', exact: true }).click();
    await resign.getByRole('button', { name: '取消' }).click();
    await expect(resign).toBeHidden();
    expect(payloads).toHaveLength(3);
    await page.getByRole('button', { name: '认输', exact: true }).click();
    await resign.getByRole('button', { name: '确认认输' }).click();
    await expect(status).toHaveText('你输了');
    await expect(board).not.toHaveAttribute('data-win-line');
    await expect(page.getByRole('button', { name: '重试保存棋谱' })).toBeVisible();
    await expect(page.getByRole('link', { name: '复盘本局' })).toHaveCount(0);
    await rmdir(brokenSave!);
    brokenSave = undefined;
    await page.getByRole('button', { name: '重试保存棋谱' }).click();
    const replay = page.getByRole('link', { name: '复盘本局' });
    await expect(replay).toHaveAttribute('href', `/replay?game=${black.fixtures[0].game_id}&step=2`);
    expect((await request.get(new URL((await replay.getAttribute('href'))!, page.url()).href)).ok()).toBe(true);
    const saved = await (await request.get(`${backend}/api/games/${black.fixtures[0].game_id}`)).json();
    expect(saved.moves[0]).toMatchObject({ x: 7, y: 7, color: 1 });
    expect(saved.result.reason).toBe('RESIGN');
    await page.waitForTimeout(230);
    await shots(page, info, 'finish');
    await replay.click();
    await expect(page.getByRole('heading', { name: '复盘实验室' })).toBeVisible();
    await expect(board).toHaveAttribute('data-game', black.fixtures[0].game_id);
    await expect(board).toHaveAttribute('data-step', '2');
    await expect(board).toHaveAttribute('data-result', saved.result.outcome);
    await page.goBack();
    await expect(status).toHaveText('你输了');
    await page.route(createPath, async route => {
      await route.fulfill({ response: await route.fetch({ postData: { ...route.request().postDataJSON(), color: 'invalid' } }) });
    }, { times: 1 });
    await page.getByRole('button', { name: '再来一局' }).click();
    await expect(page.getByRole('alert')).toContainText('在线算法对手');
    await expect(board).toHaveAttribute('data-game', black.fixtures[0].game_id);

    // Control only the color draw. The submission and every move go to the judge.
    await page.evaluate(() => { Math.random = () => .9; });
    await page.getByRole('button', { name: '再选对手' }).click();
    await color('MCTS').check();
    await color('随机').check();
    const rec = process.env.GOMOKU_P3_VIDEO === '1' ? await recordArena(page, info.outputDir) : undefined;
    const response = page.waitForResponse(r => r.url().endsWith('/api/human-games') && r.status() === 201);
    await submit.click();
    const white: Tournament = await (await response).json();
    expect(white.fixtures[0].white_id).toBe(white.fixtures[0].human_id);
    await expect(status).toHaveText('轮到你');
    await expect(board).toHaveAttribute('data-step', '1');
    await expect(page.getByRole('list', { name: '最近四手' })).toContainText('H8');
    await canvas.focus();
    await canvas.press('ArrowRight');
    await expect(page.locator('#play-board-cursor')).toHaveAttribute('data-preview', 'I8');
    await canvas.press('Enter');
    await expect(status).toHaveText('AI 思考中');
    await expect(canvas).toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: info.outputPath('white-ai-thinking.png') });
    await expect(board).toHaveAttribute('data-step', '3');
    await rec?.finish();
    await page.getByRole('button', { name: '认输', exact: true }).click();
    await resign.getByRole('button', { name: '确认认输' }).click();
    await expect(replay).toBeVisible();
    await page.evaluate(() => { Math.random = () => .1; });
    const rematch = page.waitForResponse(r => r.url().endsWith('/api/human-games') && r.status() === 201);
    await page.getByRole('button', { name: '再来一局' }).click();
    const randomBlack: Tournament = await (await rematch).json();
    expect(randomBlack.fixtures[0].black_id).toBe(randomBlack.fixtures[0].human_id);
    await expect(status).toHaveText('轮到你');
    await expect(board).toHaveAttribute('data-step', '0');
    await page.getByRole('button', { name: '认输', exact: true }).click();
    await resign.getByRole('button', { name: '确认认输' }).click();
    await expect(replay).toBeVisible();
    await page.getByRole('button', { name: '再选对手' }).click();
    await color('执白').check();
    const explicit = page.waitForResponse(r => r.url().endsWith('/api/human-games') && r.status() === 201);
    await submit.click();
    const explicitWhite: Tournament = await (await explicit).json();
    expect(explicitWhite.fixtures[0].human_id).toBe(explicitWhite.fixtures[0].white_id);
    await expect(status).toHaveText('轮到你');
    await expect(board).toHaveAttribute('data-step', '1');
    const mobile = await context.newCDPSession(page);
    await page.setViewportSize(sizes[2]);
    await mobile.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const [x, y] = await point(page, 0, 0);
    const beforeTouch = payloads.length;
    await mobile.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const delta of [14, 35, 60, 95]) await mobile.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + delta }] });
    await mobile.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(board).toHaveAttribute('data-step', '1');
    expect(payloads).toHaveLength(beforeTouch);
    const [tapX, tapY] = await point(page, 14, 14);
    await mobile.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tapX, y: tapY }] });
    await mobile.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => payloads.length).toBe(beforeTouch + 1);
    expect(payloads.at(-1)).toEqual({ x: 14, y: 14, turn: 2 });
    await expect(board).toHaveAttribute('data-step', '3');
    await mobile.detach();
    await page.setViewportSize(sizes[0]);
    await page.getByRole('button', { name: '认输', exact: true }).click();
    await resign.getByRole('button', { name: '确认认输' }).click();
    await expect(replay).toBeVisible();
    expect(errors).toEqual([]);
    await writeFile(info.outputPath('real-games.json'), JSON.stringify({ black: black.fixtures[0], white: white.fixtures[0], randomBlack: randomBlack.fixtures[0],
      explicitWhite: explicitWhite.fixtures[0], payloads, pageErrors: errors }, null, 2));
  } finally { if (brokenSave) await rmdir(brokenSave); }
});

type DesignPosition = { moves: string[]; lastFour: string[]; winningLine: string[] };
const design = JSON.parse(await readFile(new URL('../fixtures/play-p3.json', import.meta.url), 'utf8')) as DesignPosition[];
const hex = (value: number) => value.toString(16).repeat(32);
const xy = (address: string) => ({ x: address.charCodeAt(0) - 65, y: Number(address.slice(1)) - 1 });
function visualFrame(position: DesignPosition, humanWhite: boolean, revision: number, index: number, offset = 0,
  outcome?: 'DRAW' | 'BLACK_WIN') {
  const bot = { name: 'Alpha-Beta', player_id: hex(1), algo_tag: 'alphabeta', online: true };
  const human = { name: '本地玩家', player_id: hex(2), algo_tag: 'human' };
  const board_state = Array.from({ length: 15 }, () => Array<number>(15).fill(0));
  const moves = position.moves.map((address, i) => {
    const { x, y } = xy(address);
    const color = (i % 2) + 1;
    board_state[y][x] = color;
    return { x, y, color, turn: i + 1 };
  });
  const result = outcome ? { outcome, reason: outcome === 'DRAW' ? 'BOARD_FULL' : 'FIVE', winning_line: position.winningLine.map(xy) } : null;
  const phase = outcome ? 'FINISHED' : 'WAIT_MOVE';
  const black_id = humanWhite ? bot.player_id : human.player_id, white_id = humanWhite ? human.player_id : bot.player_id;
  const fixture = { game_id: hex(index), sequence: 1, human_id: human.player_id, black_id, white_id, phase, result,
    opening_id: 'empty', record_saved: Boolean(outcome) };
  const current_player_id = outcome ? null : moves.length % 2 ? white_id : black_id;
  return {
    type: 'SNAPSHOT', revision, players: [bot], save_error: null,
    tournament: { tournament_id: hex(index + 5), kind: 'human', created_at: '2026-12-17', status: outcome ? 'COMPLETED' : 'RUNNING',
      players: [human, bot], timeout_ms: 2000, fixtures: [fixture], openings: [] },
    game: { ...fixture, initial_moves: [], moves: moves.slice(offset), turn: outcome ? null : moves.length + 1, current_player_id,
      remaining_ms: current_player_id === bot.player_id ? 2000 : null, offset, board_state },
  };
}

for (const white of [false, true]) test(`P3 design fixtures with player ${white ? 'white' : 'black'}`, async ({ page }, info) => {
  let socket!: WebSocketRoute;
  let requests = 0;
  page.on('request', request => { if (request.method() === 'POST') requests++; });
  await page.routeWebSocket('**/ws/live', route => {
    socket = route;
    route.send(JSON.stringify(visualFrame(design[0], white, 1, 4)));
  });
  await page.goto('/play');
  const board = page.getByTestId('arena-board');
  const status = page.getByTestId('play-status');
  const canvas = page.getByRole('group', { name: '人机棋盘' });
  const last = page.getByRole('list', { name: '最近四手' }).locator('b');
  await expect(board).toHaveAttribute('data-step', '8');
  await expect(last).toHaveText(design[0].lastFour);
  await expect(page.getByText('AI 思考透视')).toHaveCount(0);
  await expect(status).toHaveText(white ? 'AI 思考中' : '轮到你');
  await page.mouse.move(...await point(page, 7, 5));
  if (white) {
    await page.mouse.click(...await point(page, 7, 5));
    await expect(page.locator('#play-board-cursor')).not.toHaveAttribute('data-preview');
  } else {
    await expect(page.locator('#play-board-cursor')).toHaveAttribute('data-preview', 'H6');
    await page.screenshot({ path: info.outputPath('fixture-hover-H6.png') });
  }
  await expect(board).toHaveAttribute('data-step', '8');
  expect(requests).toBe(0);

  const beforeWin = { ...design[1], moves: design[1].moves.slice(0, 12) };
  socket.send(JSON.stringify(visualFrame(beforeWin, white, 2, 5)));
  await expect(board).toHaveAttribute('data-step', '12');
  const win = JSON.stringify(visualFrame(design[1], white, 3, 5, 12, 'BLACK_WIN'));
  socket.send(win);
  socket.send(win);
  await expect(board).toHaveAttribute('data-win-line', 'H6 H7 H8 H9 H10');
  await expect(status).toHaveText(white ? '你输了' : '你赢了');
  await expect(last).toHaveText(design[1].lastFour);
  await expect(canvas).toHaveAttribute('aria-disabled', 'true');
  socket.send(JSON.stringify(visualFrame(design[0], white, 4, 4)));
  await expect(board).toHaveAttribute('data-game', hex(5));
  await expect(board).toHaveAttribute('data-step', '13');
  if (!white) {
    await page.waitForTimeout(390);
    await shots(page, info, 'fixture-five');
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const transforms = [(x: number, y: number) => [y, x], (x: number, y: number) => [x + y - 7, y]];
  for (const [i, transform] of transforms.entries()) {
    const reshape = (address: string) => {
      const { x, y } = xy(address);
      const [col, row] = transform(x, y);
      return String.fromCharCode(65 + col) + (row + 1);
    };
    const variant = { ...design[1], moves: design[1].moves.map(reshape), winningLine: design[1].winningLine.map(reshape) };
    socket.send(JSON.stringify(visualFrame(variant, white, 5 + i, 6 + i, 0, 'BLACK_WIN')));
    await expect(board).toHaveAttribute('data-win-line', variant.winningLine.join(' '));
  }
  socket.send(JSON.stringify(visualFrame({ ...design[0], winningLine: [] }, white, 7, 8, 0, 'DRAW')));
  await expect(status).toHaveText('和棋');
  await expect(board).not.toHaveAttribute('data-win-line');
  expect(requests).toBe(0);
});
