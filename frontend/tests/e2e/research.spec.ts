import { expect, test } from '@playwright/test';
import { catalog, cleanPairs, isMatch, isTest, moves, pairs, standings, timeout } from '../../src/research/model';

test('published cohorts reproduce recorded totals and exclude TCP probes', async ({ request }) => {
  const response = await request.get('/api/experiments');
  expect(response.ok()).toBe(true);
  const data = catalog.parse(await response.json());
  const runs = data.runs.filter(isMatch);
  const ids = runs.flatMap((r) => r.games.map((g) => g.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.every((id) => data.available.includes(id))).toBe(true);
  for (const [key, count, steps] of [
    ['screen', 14, 1236],
    ['choose', 10, 962],
    ['final', 30, 1898],
    ['work', 6, 360],
  ] as const) {
    const batch = runs.find((r) => r.id === key)!;
    expect(batch.games).toHaveLength(count);
    expect(pairs(batch.games)).toBe(count / 2);
    expect(moves(batch)).toBe(steps);
    expect(batch.games.filter(timeout)).toHaveLength(0);
  }
  const league = standings(runs.find((r) => r.id === 'final')!.games);
  expect(league[0]).toMatchObject({ name: 'M8', points: 9.5, wins: 9, draws: 1, losses: 0 });
  const screen = runs.find((r) => r.id === 's4-screen')!;
  expect(screen.games.filter(timeout)).toHaveLength(4);
  expect(cleanPairs(screen.games)).toHaveLength(30);
  for (const [id, correct] of [
    ['new', 17],
    ['compiled', 16],
  ] as const) {
    const run = data.runs.filter(isTest).find((r) => r.id === id)!;
    expect(run.rows.find((r) => r.name === 'M1')).toMatchObject({ correct, total: 20 });
    expect(run.observations).toBe(308);
  }
});

test('performance curve, replay and historical case share formal move numbering', async ({ page }) => {
  await page.goto('/analysis/performance');
  const board = page.getByTestId('arena-board');
  await expect(board).toBeVisible();
  const slider = page.getByLabel('选取正式手数');
  await slider.fill('10');
  await expect(board).toHaveAttribute('data-step', '10');
  await page.getByRole('img', { name: /逐手裁判耗时/ }).click({ position: { x: 310, y: 120 } });
  await expect(board).not.toHaveAttribute('data-step', '10');
  const position = await board.getAttribute('data-position');
  await page.getByRole('link', { name: /复盘本手/ }).click();
  await expect(page).toHaveURL(/replay\?game=/);
  await expect(board).toHaveAttribute('data-position', position!);
  await page.goto('/analysis/tactics?tab=case');
  for (const step of [24, 32]) {
    await page.getByRole('button', { name: '正式 ' + step + ' 手' }).click();
    await expect(board).toHaveAttribute('data-step', String(step - 1));
    await expect(page.getByTitle('E7 · 离线核验点')).toBeVisible();
    await expect(page.getByRole('link', { name: /复盘本手/ })).toHaveAttribute(
      'href',
      new RegExp('step=' + step + '$'),
    );
  }
});

test('archive filtering, configuration changes and timeout sensitivity', async ({ page }) => {
  await page.goto('/experiments');
  await page.getByRole('button', { name: /阶段五对战/ }).click();
  await expect(page.getByText('匹配 4 条实验档案')).toBeVisible();
  await page.getByLabel('搜索实验').fill('六引擎');
  await page.getByRole('link', { name: /六引擎/ }).click();
  await expect(page.getByRole('link', { name: '复盘 ↗' })).toHaveCount(30);
  await page.goto('/analysis');
  await page.getByRole('button', { name: /GP Greedy/ }).click();
  await expect(page.getByText('Greedy · GP')).toBeVisible();
  await page.getByRole('link', { name: '算法对比' }).click();
  await page.getByRole('button', { name: '选型', exact: true }).click();
  await expect(page.getByText('select5 / 519193')).toBeVisible();
  await page.goto('/analysis/ablation?tab=guard');
  await expect(page.getByText(/32 \/ 32/)).toBeVisible();
  await page.getByRole('link', { name: /实战超时/ }).click();
  await page.getByRole('button', { name: '排除受影响整对' }).click();
  await expect(page.getByText('30', { exact: true }).first()).toBeVisible();
});
