import { expect, test } from '@playwright/test';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { recordSchema } from '../../src/arena/protocol';

const caseId = 'f1a4620f44b94a8dba58e42302847a6c';
const study = `/replay?game=${caseId}&step=24&study=1`;

test('archive, analysis provenance, routing, tactics and independent players', async ({ page, request }) => {
  const response = await request.get(`/api/games/${caseId}`);
  expect(response.ok()).toBe(true);
  const game = recordSchema.parse(await response.json());
  expect(game.result?.reason).toBe('FIVE');
  await page.goto(study);
  const board = page.getByTestId('arena-board');
  await expect(board).toHaveAttribute('data-game', caseId);
  await expect(page.getByText('已核对历史棋局 ID', { exact: false })).toBeVisible();
  await expect(board).toHaveAttribute('data-step', '23');
  const pre = await board.getAttribute('data-position');
  await page.getByRole('button', { name: '下一帧' }).click();
  await expect(page.getByLabel('候选与推演覆盖层')).toBeVisible();
  await expect(board).toHaveAttribute('data-position', pre!);
  await page.getByRole('button', { name: '实战记录', exact: true }).click();
  await expect(board).toHaveAttribute('data-step', '24');
  await page.getByRole('button', { name: '更多分析' }).click();
  await page.getByRole('button', { name: '同局面三算法对比' }).click();
  const comparison = page.getByRole('region', { name: '三算法同局面对比' });
  await expect(comparison.getByRole('button')).toHaveCount(3);
  await expect(page.getByRole('button', { name: '同局面三算法对比' })).toHaveCount(0);
  await comparison.getByRole('button', { name: /Alpha-Beta/ }).click();
  await expect(board).toHaveAttribute('data-position', pre!);
  await page.getByRole('button', { name: '退出预览' }).click();
  await page.getByRole('button', { name: '更多分析' }).click();
  await page.getByRole('button', { name: '教学推演', exact: true }).click();
  await page.getByRole('button', { name: '下一次剪枝' }).click();
  await expect(page.getByRole('button', { name: '下一次剪枝' })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Minimax 对照' })).toContainText('两者根值');
  await expect(page.getByRole('region', { name: 'Minimax 对照' })).not.toContainText('不一致');
  await page.getByRole('button', { name: '展开搜索树' }).click();
  await expect(page.getByRole('dialog', { name: '搜索树' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '搜索树' })).toHaveCount(0);
  await page.getByRole('button', { name: '播放决策' }).click();
  await expect(page.getByRole('button', { name: '暂停决策' })).toBeVisible();
  await page.getByRole('button', { name: '播放棋局' }).click();
  await expect(page.getByRole('button', { name: '暂停决策' })).toHaveCount(0);
  await page.getByLabel('复盘倍速').selectOption('4');
  await expect.poll(async () => Number(await board.getAttribute('data-step'))).toBeGreaterThan(24);
  await page.getByRole('button', { name: '暂停棋局' }).click();
  await page.getByRole('button', { name: '终盘' }).click();
  await expect(board).toHaveAttribute('data-step', String(game.moves.length));
  await expect(board).toHaveAttribute('data-result', game.result!.outcome);
  await expect(board).toHaveAttribute('data-win-line', game.result!.winning_line.map(({ x, y }) => String.fromCharCode(65 + x) + (y + 1)).join(' '));
  await page.reload();
  await expect(board).toHaveAttribute('data-step', String(game.moves.length));
  await page.getByRole('button', { name: '首手前' }).click();
  await expect(board).toHaveAttribute('data-step', '0');
  await expect(board).not.toHaveAttribute('data-result');
  await page.getByRole('region', { name: '棋谱棋盘' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(board).toHaveAttribute('data-step', '1');
  for (const [width, height] of [[1920, 1080], [1440, 900], [1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(board).toBeVisible();
    if (width >= 1366) await expect(page.getByRole('button', { name: '播放棋局' })).toBeInViewport();
  }
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '竞技场' }).click();
  await page.goBack();
  await expect(board).toHaveAttribute('data-step', '1');
  const legacy = await page.getByRole('link', { name: '在旧版复盘中打开' }).getAttribute('href');
  expect(legacy).toBe(`/static/lab.html?game=${caseId}&step=5`);
  expect((await request.get(legacy!)).ok()).toBe(true);
});

test('JSON array import isolates bad games and restarts the session', async ({ page }) => {
  await page.goto('/replay');
  await page.getByLabel('本地棋谱文件').setInputFiles({
    name: 'batch.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([
      { black: 'A', white: 'B', initial_moves: ['H8', 'H7'], moves: ['I9', 'J8'] },
      { black: 'C', white: 'D', moves: ['A1', 'O15'] },
      { moves: ['H8', 'H8'] },
    ])),
  });
  await expect(page.getByText('已读入 2 局 · 1 条错误')).toBeVisible();
  await page.getByText('查看错误').click();
  await expect(page.getByText('第 2 枚棋子的坐标、手数、颜色或占位无效。', { exact: false })).toBeVisible();
  const board = page.getByTestId('arena-board');
  await expect(board).toHaveAttribute('data-step', '0');
  const first = await board.getAttribute('data-game');
  await page.getByRole('button', { name: '下一手' }).click();
  await expect(board).toHaveAttribute('data-step', '1');
  await page.getByRole('button', { name: '战术分析', exact: true }).click();
  await page.getByLabel('选择对局').selectOption({ label: 'C / D' });
  await expect(board).not.toHaveAttribute('data-game', first!);
  await expect(board).toHaveAttribute('data-step', '0');
  await expect(page.getByRole('button', { name: '实战记录', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('请重新导入原文件');
});

test('all reference games and genuine telemetry', async ({ page }) => {
  const folder = process.env.GOMOKU_P4_SAMPLES;
  test.skip(!folder, 'Set GOMOKU_P4_SAMPLES to validate the private design package.');
  const paths = (await readdir(folder!)).filter(file => file.endsWith('.json')).map(file => resolve(folder!, file));
  await page.goto('/replay');
  await page.getByLabel('本地棋谱目录').setInputFiles(folder!);
  expect(paths).toHaveLength(13);
  await expect(page.getByText('已读入 13 局')).toBeVisible();
  const game = page.getByLabel('选择对局'), board = page.getByTestId('arena-board');
  await expect(game.locator('option')).toHaveCount(14);
  await game.selectOption('109de1e3b01c4079aea7f5bf5a31da80');
  const jump = page.getByLabel('跳转手数');
  const go = page.getByRole('button', { name: '跳转', exact: true });
  await jump.fill('3'); await go.click();
  await expect(page.getByRole('button', { name: '播放决策' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: '候选落点' }).getByRole('button')).toHaveCount(5);
  await page.getByRole('button', { name: /展开其余/ }).click();
  await expect(page.getByRole('group', { name: '候选落点', exact: true })).toContainText('G8');
  await page.getByRole('button', { name: '热力图' }).click();
  await expect(page.getByRole('button', { name: '热力图' })).toHaveAttribute('aria-pressed', 'true');
  await game.selectOption('2d3a630a1d2147d3b249c2a3da1e3798');
  await jump.fill('6'); await go.click();
  await page.getByText('决策过程', { exact: true }).click();
  await page.getByRole('button', { name: '最终根节点统计' }).click();
  await expect(page.getByLabel('搜索树', { exact: true })).toBeVisible();
  await expect(page.getByText('334', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '搜索采样' }).click();
  await expect(page.getByTestId('decision-source')).toHaveText('裁判快照');
  await expect(board).toHaveAttribute('data-step', '5');
  await jump.fill('5'); await go.click();
  await page.getByText('决策过程', { exact: true }).click();
  await page.getByRole('button', { name: '截断样例', exact: true }).click();
  await expect(page.getByTestId('decision-source')).toHaveText('截断样例 1');
});
