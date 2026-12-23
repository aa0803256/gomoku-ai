import { expect, test } from '@playwright/test';

test('home separates a held drag from a replay and releases the board on navigation', async ({ page }) => {
  await page.goto('/');
  const count = page.getByTestId('move-count');
  await expect.poll(async () => Number(await count.textContent()), { timeout: 18000 }).toBeGreaterThan(5);
  await expect(page.getByRole('banner').getByRole('button')).toHaveCount(0);
  const surface = page.locator('[data-enter=board]');
  await surface.hover();
  const beforeDrag = Number(await count.textContent());
  await page.mouse.down();
  await expect(surface).toHaveAttribute('data-held', 'true');
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + box.width * .7, box.y + box.height * .6, { steps: 12 });
  await page.mouse.up();
  expect(Number(await count.textContent())).toBeGreaterThanOrEqual(beforeDrag);
  await expect.poll(async () => Number(await count.textContent())).toBeGreaterThan(beforeDrag);
  await surface.click();
  await expect.poll(async () => Number(await count.textContent())).toBeLessThan(3);
  await page.getByRole('link', { name: '实验档案', exact: true }).click();
  await expect(page.getByLabel('搜索实验')).toBeVisible();
  await expect(surface).toHaveCount(0);
});

test('compiled styles animate a route and filtered list, empty archives recover', async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener('animationstart', event => {
      document.body.dataset.animations = (document.body.dataset.animations ?? '') + ' ' + event.animationName;
    });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.route('**/api/experiments', route => route.fulfill({ json: { runs: [], available: [] } }));
  await page.goto('/experiments');
  await expect(page.getByRole('alert')).toContainText('暂无实验档案');
  await page.unroute('**/api/experiments');
  await page.getByRole('button', { name: '重新读取' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-animations', /page-arrive/);
  await page.evaluate(() => { document.body.dataset.animations = ''; });
  await page.getByRole('button', { name: /阶段五对战/ }).click();
  await expect(page.locator('body')).toHaveAttribute('data-animations', /reveal/);
});

test('archive preserves search, opening and scroll when returning from a real game', async ({ page }) => {
  await page.goto('/analysis');
  await page.getByRole('link', { name: '实验档案', exact: true }).first().click();
  const search = page.getByLabel('搜索实验');
  await search.fill('C++ 与 Python');
  await page.getByRole('link', { name: /C\+\+ 与 Python/ }).click();
  const opening = page.getByLabel('按开局筛选');
  await opening.selectOption('balanced');
  const games = page.getByRole('link', { name: '复盘 ↗' });
  await expect(games).toHaveCount(2);
  await games.last().scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => scrollY);
  expect(y).toBeGreaterThan(0);
  const link = new URL((await games.last().getAttribute('href'))!, page.url());
  await games.last().click();
  const board = page.getByTestId('arena-board');
  await expect(board).toHaveAttribute('data-game', link.searchParams.get('game')!);
  await expect(board).toHaveAttribute('data-step', link.searchParams.get('step')!);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await page.goBack();
  await expect(opening).toHaveValue('balanced');
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(y, -1);
  await page.getByRole('link', { name: /全部档案/ }).click();
  await expect(search).toHaveValue('C++ 与 Python');
  await search.fill('no-such-experiment');
  await expect(page.getByText(/没有符合条件的实验/)).toBeVisible();
  await page.getByRole('button', { name: '清空筛选' }).click();
  await expect(search).toHaveValue('');
});

test('historical case returns to the selected pre-move position with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/analysis/tactics?tab=case');
  const board = page.getByTestId('arena-board');
  await page.getByRole('button', { name: '正式 32 手' }).click();
  await expect(board).toHaveAttribute('data-step', '31');
  const position = await board.getAttribute('data-position');
  await page.getByRole('link', { name: /复盘本手/ }).click();
  await expect(board).toHaveAttribute('data-step', '32');
  await page.goBack();
  await expect(board).toHaveAttribute('data-position', position!);
  await expect(page.getByTitle('E7 · 离线核验点')).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test('retry failed reads and keep mobile controls apart', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/experiments', route => route.abort());
  await page.goto('/analysis/performance');
  await expect(page.getByRole('alert')).toContainText('无法读取实验档案');
  await page.unroute('**/api/experiments');
  await page.route('**/api/games/*', route => route.abort());
  await page.getByRole('button', { name: '重新读取' }).click();
  await expect(page.getByRole('alert')).toContainText('棋谱读取失败');
  await page.unroute('**/api/games/*');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByTestId('arena-board')).toBeVisible();
  const batch = (await page.getByLabel('选择实战批次').boundingBox())!;
  const tab = (await page.getByRole('button', { name: '逐手耗时' }).boundingBox())!;
  expect(batch.y).toBeGreaterThan(tab.y + tab.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
