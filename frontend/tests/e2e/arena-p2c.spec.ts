import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import type { Opening, Tournament } from '../../src/arena/protocol';
import { recordArena } from './arenaRecording';

const viewport = [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 390, height: 844 }];
const names = { greedy: 'Greedy', mcts: 'MCTS', alphabeta: 'Alpha-Beta' };
const createPath = '**/api/tournaments';
test.use({ deviceScaleFactor: 2 });

async function capture(page: Page, info: TestInfo, name: string, prepare?: (width: number) => Promise<void>) {
  for (const size of viewport) {
    await page.setViewportSize(size);
    await prepare?.(size.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}-${size.width}.png`), fullPage: size.width === 390 && name !== 'create' });
  }
  await page.setViewportSize(viewport[0]);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
}

test('P2c browser creation, saved standings, history and retry against the judge', async ({ page, request }, info) => {
  const backend = info.config.metadata.backendUrl as string;
  const data = resolve('..', String(info.config.metadata.data));
  const isolation = resolve('..', '.test-data-frontend') + sep;
  expect(data.startsWith(isolation)).toBe(true);
  await mkdir(resolve(data, 'games'), { recursive: true });
  await page.goto('/arena');
  const launch = page.getByRole('button', { name: '新建赛事' });
  const dialog = page.getByRole('dialog', { name: '新建赛事' });
  const checkbox = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  const submit = dialog.getByRole('button', { name: '开始赛事' });
  const preview = dialog.getByRole('list', { name: '双循环预览' }).getByRole('listitem');
  await launch.click();
  await expect(preview).toHaveCount(6);
  await expect(dialog.getByRole('group', { name: '开局方案' }).getByRole('checkbox')).toHaveCount(8);
  await expect(dialog.getByRole('spinbutton', { name: /单步时限/ })).toHaveValue('2000');
  await expect(dialog.getByRole('spinbutton', { name: '随机种子' })).toHaveValue('1');
  await expect(dialog.getByRole('button', { name: '关闭' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(submit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(launch).toBeFocused();

  await launch.click();
  await expect(preview).toHaveCount(6);
  const openings = await (await request.get(`${backend}/api/openings`)).json() as Opening[];
  const miniBoards = await dialog.locator('[data-opening]').evaluateAll(boards => boards.map(board => ({
    id: board.getAttribute('data-opening'), moves: [...board.querySelectorAll<HTMLElement>('[data-ply]')].map((stone, index) => ({
      x: Number(stone.dataset.x), y: Number(stone.dataset.y), ply: Number(stone.dataset.ply), white: stone.dataset.white === 'true',
      positionMatches: Math.abs(parseFloat(stone.style.left) - (6 + Number(stone.dataset.x) * 88 / 14)) < .001
        && Math.abs(parseFloat(stone.style.top) - (6 + Number(stone.dataset.y) * 88 / 14)) < .001 && Number(stone.dataset.ply) === index + 1,
    })),
  })));
  expect(miniBoards).toEqual(openings.map(opening => ({ id: opening.opening_id,
    moves: opening.initial_moves!.map((point, index) => ({ ...point, ply: index + 1, white: Boolean(index % 2), positionMatches: true })),
  })));
  let landing: Promise<number[]> | undefined;
  for (const opening of openings) {
    if (opening.opening_id === 'balanced') {
      landing = page.evaluate(id => new Promise<number[]>(resolve => {
        const board = document.querySelector(`[data-opening="${id}"]`)!;
        const order: number[] = [];
        const timer = setTimeout(() => { board.removeEventListener('animationstart', collect); resolve(order); }, 1600);
        function collect(event: Event) {
          const stone = event.target as HTMLElement;
          if (!stone.dataset.ply) return;
          order.push(Number(stone.dataset.ply));
          if (order.length === board.querySelectorAll('[data-ply]').length) {
            clearTimeout(timer);
            board.removeEventListener('animationstart', collect);
            resolve(order);
          }
        }
        board.addEventListener('animationstart', collect);
      }), opening.opening_id);
    }
    await checkbox(opening.name).check();
  }
  expect(await landing).toEqual([1, 2, 3, 4]);
  await expect(preview).toHaveCount(48);
  await expect(dialog.getByRole('status').filter({ hasText: '48 场' })).toHaveCount(1);
  await page.setViewportSize(viewport[1]);
  const list = dialog.getByRole('list', { name: '双循环预览' });
  const listTop = await list.evaluate(node => node.getBoundingClientRect().top);
  const submitTop = await submit.evaluate(node => node.getBoundingClientRect().top);
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  expect(await list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(await submit.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(submitTop);
  expect(await list.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(listTop);
  await expect(submit).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('create-48-1366.png'), animations: 'disabled' });
  await list.evaluate(node => { node.scrollTop = 0; });
  await page.screenshot({ path: info.outputPath('create-48-1366-top.png'), animations: 'disabled' });
  for (const opening of openings.filter(opening => opening.opening_id !== 'empty')) await checkbox(opening.name).uncheck();
  await expect(preview).toHaveCount(6);
  await expect(list.locator('[data-leaving="true"]')).toHaveCount(0);
  await capture(page, info, 'create', async width => {
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (width === 390) {
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport();
      await page.screenshot({ path: info.outputPath('create-mobile-submit.png') });
      await dialog.evaluate(node => { node.scrollTop = 0; });
    }
  });

  await checkbox('中心对峙').check();
  await expect(preview).toHaveCount(12);
  await checkbox('空盘').uncheck();
  await checkbox('中心对峙').uncheck();
  await expect(submit).toBeDisabled();
  await checkbox('中心对峙').check();
  await checkbox('Greedy').uncheck();
  await expect(preview).toHaveCount(2);
  await checkbox('MCTS').uncheck();
  await expect(submit).toBeDisabled();
  await checkbox('MCTS').check();
  const timeout = dialog.getByRole('spinbutton', { name: /单步时限/ });
  const seed = dialog.getByRole('spinbutton', { name: '随机种子' });
  await dialog.getByRole('button', { name: '增加单步时限' }).click();
  await expect(timeout).toHaveValue('2100');
  await dialog.getByRole('button', { name: '减少单步时限' }).click();
  await expect(timeout).toHaveValue('2000');
  await seed.press('ArrowUp');
  await expect(seed).toHaveValue('2');
  await dialog.getByRole('button', { name: '减少随机种子' }).click();
  await expect(seed).toHaveValue('1');
  await timeout.fill('600');

  // The live judge rejects a malformed request. The form retains the user's actual input.
  await page.route(createPath, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    await route.fulfill({ response: await route.fetch({ postData: { ...route.request().postDataJSON(), timeout_ms: 0 } }) });
  });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('单步时限应为正整数');
  await expect(timeout).toHaveValue('600');
  await page.unroute(createPath);

  let event: Tournament | undefined;
  let unavailableRecord: string | undefined;
  let writes = 0;
  try {
    // A single game destination is made unavailable in the runner's isolated data folder.
    // Let WebSocket and read-back confirm creation after the accepted HTTP response is lost.
    await page.route(createPath, async route => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      writes++;
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      event = await response.json() as Tournament;
      expect(event.fixtures).toHaveLength(2);
      const id = event.fixtures[0].game_id;
      expect(id).toMatch(/^[a-f0-9]{32}$/);
      const destination = resolve(data, 'games', `${id}.json`);
      await mkdir(destination);
      unavailableRecord = destination;
      await route.abort();
    });
    const recording = process.env.GOMOKU_P2C_VIDEO === '1' ? await recordArena(page, info.outputDir) : undefined;
    const arrival = page.evaluate(() => new Promise<{ duration: number; modalOpen: boolean; seats: number } | null>(resolve => {
      const end = performance.now() + 14_000;
      function sample() {
        const animations = document.getAnimations();
        const board = animations.find(animation => animation.id === 'arena-created-board');
        const duration = board?.effect?.getTiming().duration;
        if (typeof duration === 'number') {
          resolve({ duration, modalOpen: Boolean(document.querySelector('dialog[open]')),
            seats: animations.filter(animation => animation.id === 'arena-created-seat').length });
        } else if (performance.now() > end) resolve(null);
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }));
    await submit.dblclick();
    await expect(dialog).toBeHidden();
    expect(await arrival).toEqual({ duration: 440, modalOpen: false, seats: 2 });
    await expect(page.getByTestId('arena-board')).toHaveAttribute('data-game', event!.fixtures[0].game_id);
    await expect.poll(async () => Number(await page.getByTestId('arena-board').getAttribute('data-step'))).toBeGreaterThan(3);
    await page.screenshot({ path: info.outputPath('created-live.png') });
    await recording?.finish();
    expect(writes).toBe(1);
    await page.unroute(createPath);

    const detail = async () => (await request.get(`${backend}/api/tournaments/${event!.tournament_id}`)).json() as Promise<Tournament>;
    const retry = page.getByRole('button', { name: '重试保存棋谱' });
    await expect(retry).toBeVisible({ timeout: 100_000 });
    await expect.poll(async () => (await detail()).status).toBe('PAUSED_IO');
    expect((await detail()).fixtures.filter(fixture => fixture.record_saved)).toHaveLength(0);
    const results = page.getByRole('tab', { name: '成绩' });
    await page.getByRole('tab', { name: '赛程' }).press('ArrowRight');
    await expect(results).toHaveAttribute('aria-selected', 'true');
    const table = page.getByRole('list', { name: '赛事成绩' });
    await expect(table.getByText('—', { exact: true })).toHaveCount(2);
    await expect(table.getByText('0 胜　0 和　0 负', { exact: true })).toHaveCount(2);
    await rmdir(unavailableRecord!);
    unavailableRecord = undefined;
    await retry.click();
    await expect.poll(async () => (await detail()).status, { timeout: 100_000 }).toBe('COMPLETED');
    const finished = await detail();
    expect(finished.fixtures.every(fixture => fixture.record_saved)).toBe(true);
    expect(finished.standings!.reduce((sum, row) => sum + row.wins + row.losses + row.draws, 0)).toBe(4);
    for (const player of finished.players) {
      const stats = finished.standings!.find(item => item.player_id === player.player_id)!;
      await expect(table.locator(`[data-player="${player.player_id}"]`))
        .toContainText(`${stats.wins} 胜　${stats.draws} 和　${stats.losses} 负`);
    }
    const history = page.getByLabel('查看赛事');
    await history.selectOption(finished.tournament_id);
    await expect(page.getByTestId('arena-match-status')).toHaveText('赛事存档');
    await expect(page.getByTestId('arena-board')).toHaveAttribute('data-game', finished.fixtures[1].game_id);
    await capture(page, info, 'results', async width => {
      if (width === 390) await page.getByText('赛程与成绩', { exact: true }).click();
      await expect(table).toBeVisible();
      await table.scrollIntoViewIfNeeded();
    });
    await page.getByRole('button', { name: '查看赛程', exact: true }).click();
    await expect(page.getByRole('tab', { name: '赛程' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('li[aria-current="step"]')).toBeFocused();
    const link = page.getByRole('link', { name: '复盘本局' });
    expect((await request.get(new URL((await link.getAttribute('href'))!, page.url()).href)).ok()).toBe(true);
    const replayId = finished.fixtures[1].game_id;
    const replayFile = resolve(data, 'games', `${replayId}.json`);
    const original = await readFile(replayFile, 'utf8');
    await page.getByLabel('存档操作').click();
    await page.getByRole('button', { name: '隐藏此赛事' }).click();
    await page.getByRole('dialog', { name: '隐藏此赛事' }).getByRole('button', { name: '确认隐藏' }).click();
    await expect(history.locator(`option[value="${finished.tournament_id}"]`)).toHaveCount(0);
    expect((await request.get(`${backend}/api/games/${replayId}`)).status()).toBe(404);
    expect(await readFile(replayFile, 'utf8')).toEqual(original);
    await writeFile(info.outputPath('created-and-retried.json'), JSON.stringify(finished, null, 2));
  } finally {
    if (unavailableRecord) await rmdir(unavailableRecord);
  }
});

test('P2c live stop targets the confirmed fixture and leaves later fixtures queued', async ({ page, request }, info) => {
  const backend = info.config.metadata.backendUrl as string;
  await page.goto('/arena');
  await page.getByRole('button', { name: '新建赛事' }).click();
  const create = page.getByRole('dialog', { name: '新建赛事' });
  await create.getByRole('checkbox', { name: '中心对峙' }).check();
  await create.getByRole('spinbutton', { name: /单步时限/ }).fill('1100');
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/tournaments'));
  await create.getByRole('button', { name: '开始赛事' }).click();
  const tournament = await (await created).json() as Tournament;
  expect(tournament.fixtures).toHaveLength(12);
  const expected: { black: string; white: string; opening: string }[] = [];
  for (const opening of ['empty', 'balanced']) for (let i = 0; i < tournament.players.length; i++) {
    const black = tournament.players[i].player_id;
    for (const { player_id: white } of tournament.players.slice(i + 1)) expected.push({ black, white, opening }, { black: white, white: black, opening });
  }
  expect(tournament.fixtures.map(row => ({ black: row.black_id, white: row.white_id, opening: row.opening_id }))).toEqual(expected);
  expect(tournament.players.map(player => names[player.name as keyof typeof names]).filter(Boolean)).toHaveLength(3);
  await expect(create).toBeHidden();
  const stop = page.getByRole('button', { name: '本局结束后停止', exact: true });
  const confirm = page.getByRole('dialog', { name: '本局结束后停止' });
  const detail = async () => (await request.get(`${backend}/api/tournaments/${tournament.tournament_id}`)).json() as Promise<Tournament>;
  await expect.poll(async () => Number(await page.getByTestId('arena-board').getAttribute('data-step'))).toBeGreaterThan(3);
  await capture(page, info, 'live', async width => {
    if (width === 390) await page.getByText('赛程与成绩', { exact: true }).click();
    await expect(stop).toBeVisible();
  });
  await stop.click();
  await confirm.getByRole('button', { name: '取消' }).click();
  await expect(confirm).toBeHidden();
  expect((await detail()).stop_requested).toBe(false);
  await stop.click();
  const requested = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/${tournament.tournament_id}/stop`));
  await confirm.getByRole('button', { name: '确认停止' }).click();
  const response = await requested;
  expect(response.status()).toBe(200);
  expect((await response.json()).stop_requested).toBe(true);
  const saved = page.getByText('赛事已停止 · 当前局已保存');
  await expect(page.getByText('本局后停止', { exact: true }).or(saved)).toBeVisible();
  await expect(saved).toBeVisible({ timeout: 100_000 });
  const stopped = await detail();
  expect(stopped.status).toBe('STOPPED');
  expect(stopped.fixtures.some(fixture => fixture.record_saved)).toBe(true);
  expect(stopped.fixtures.at(-1)?.phase).toBe('QUEUED');
  await writeFile(info.outputPath('stopped.json'), JSON.stringify(stopped, null, 2));
  // Restore the idle state for the other suites using this runner's isolated judge.
  expect((await request.delete(`${backend}/api/tournaments/${tournament.tournament_id}`)).ok()).toBe(true);
});
