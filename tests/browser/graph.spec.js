import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const snapshot = JSON.parse(readFileSync('public/data/hips.json', 'utf8'));

test.beforeEach(async ({ page }) => {
  // Exercise the real snapshot fallback without depending on the live API.
  await page.route('https://www.preventionweb.net/api/terms/hips', route => route.abort());
});

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([]);
});

test('Web draws the graph, zooms and follows a causal link', async ({ page }) => {
  await page.goto('./');
  await page.locator('.start-card[data-view="web"]').click();
  await expect(page.locator('.eb-node circle')).toHaveCount(snapshot.nodes.length);

  const canvas = page.locator('.eb-canvas');
  await expect(canvas).toBeVisible();
  const paintedPixels = () => canvas.evaluate(el => {
    const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    let count = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i]) count++;
    }
    return count;
  });
  await expect.poll(paintedPixels).toBeGreaterThan(snapshot.edges.length);
  await page.locator('#edge-toggle').uncheck();
  await expect.poll(paintedPixels).toBe(0);
  await page.locator('#edge-toggle').check();
  await expect.poll(paintedPixels).toBeGreaterThan(snapshot.edges.length);

  const scale = () => page.locator('.eb-main').evaluate(g => g.getCTM().a);
  const initial = await scale();
  await page.locator('#btn-zoom-in').click();
  await expect.poll(scale).toBeCloseTo(initial * 1.3, 3);
  await page.locator('#btn-zoom-out').click();
  await expect.poll(scale).toBeCloseTo(initial, 3);

  await page.locator('.eb-node[data-id$="/tl0405"] circle').click();
  await expect(page.locator('.detail-title')).toHaveText('Road Traffic Accident');
  await page.getByRole('combobox').fill('MH0600');
  await page.getByRole('option', { name: /Flooding/ }).click();
  const badge = page.locator('.badge-id');
  await expect(badge).toHaveText('MH0600');
  await expect.poll(scale).toBeGreaterThan(initial);
  await expect(badge).toHaveAttribute('href', 'https://www.undrr.org/terms/hips/mh0600');
  await page.locator('.causal-link.causes').filter({ hasText: /^Structural Failure$/ }).click();
  await expect(badge).toHaveText('TL0203');
  await expect(page).toHaveURL(/[?&]node=TL0203(&|$)/);
});

test('Cascade restores the root and finds a directed path to an effect', async ({ page }) => {
  await page.goto('./?view=cascade&node=MH0600');
  const root = page.locator('.cascade-root text');
  await page.locator('#loading-overlay').waitFor({ state: 'detached' });
  await expect(root).toHaveText('Flooding');
  await root.click();
  await expect(page.locator('.badge-id')).toHaveText('MH0600');
  await page.reload();
  await page.locator('#loading-overlay').waitFor({ state: 'detached' });
  await expect(root).toHaveText('Flooding');

  for (const direction of ['effects', 'triggers']) {
    const nodes = page.locator('.cascade-node-' + direction);
    const links = page.locator('.cascade-link-' + direction);
    await expect(nodes.first()).toBeVisible();
    await expect(links).toHaveCount(await nodes.count());
    await expect(links.first()).toBeVisible();
    expect(await links.evaluateAll(paths => paths.every(path =>
      path.getTotalLength() > 0 && getComputedStyle(path).stroke !== 'none'
    ))).toBe(true);
  }

  await page.locator('#pathfinder-toggle').click();
  await root.click();
  await page.locator('.cascade-node-effects').getByText('Structural Failure', { exact: true }).click();
  await expect(page.locator('#pathfinder-source')).toHaveValue('Flooding');
  await expect(page.locator('#pathfinder-target')).toHaveValue('Structural Failure');
  await expect(page.locator('#pathfinder-status')).toHaveText('Path: 1 hop');
});
