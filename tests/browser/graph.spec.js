import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const snapshot = JSON.parse(readFileSync('public/data/hips.json', 'utf8'));

const connectedIds = [...new Set(snapshot.edges.flatMap(edge => [edge.source, edge.target]))];

// Canvas pixels and SVG positions must move together. Allow four CSS pixels
// around each endpoint for the gaps in dashed lines and subpixel rounding.
async function expectAlignedEdges(canvas) {
  const missing = await canvas.evaluate((el, ids) => {
    const rect = el.getBoundingClientRect();
    const ctx = el.getContext('2d');
    const nodes = new Map([...document.querySelectorAll('.eb-node')].map(n => [n.dataset.id, n]));
    return ids.filter(id => {
      const node = nodes.get(id);
      if (!node) return true;
      const { e, f } = node.getScreenCTM();
      const x = Math.round((e - rect.left) * el.width / rect.width);
      const y = Math.round((f - rect.top) * el.height / rect.height);
      const pixels = ctx.getImageData(x - 4, y - 4, 9, 9).data;
      return !pixels.some((value, i) => i % 4 === 3 && value > 0);
    });
  }, connectedIds);
  expect(missing, 'Connected nodes missing painted edges').toEqual([]);
}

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
  await expect(canvas).toHaveCSS('opacity', '1');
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

  await expectAlignedEdges(canvas);
  const scale = () => page.locator('.eb-main').evaluate(g => g.getCTM().a);
  const initial = await scale();
  await page.locator('#btn-zoom-in').click();
  await expect.poll(scale).toBeCloseTo(initial * 1.3, 3);
  await expectAlignedEdges(canvas);
  await page.locator('#btn-zoom-out').click();
  await expect.poll(scale).toBeCloseTo(initial, 3);

  await expectAlignedEdges(canvas);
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

  const flood = snapshot.nodes.find(node => node.identifier === 'MH0600');
  for (const direction of ['effects', 'triggers']) {
    const nodes = page.locator('.cascade-node-' + direction);
    const links = page.locator('.cascade-link-' + direction);
    await expect(nodes.first()).toBeVisible();
    // The first level of a Cascade displays at most 15 neighbors per side.
    const endpoint = direction === 'effects' ? 'source' : 'target';
    const expected = Math.min(15, snapshot.edges.filter(edge => edge[endpoint] === flood.id).length);
    await expect(nodes).toHaveCount(expected);
    await expect(links).toHaveCount(expected);
    await expect(links.first()).toBeVisible();
    const invisible = await links.evaluateAll(paths => {
      // Let Chromium resolve the stroke color's alpha, including CSS variables.
      const sample = new OffscreenCanvas(1, 1).getContext('2d');
      return paths.flatMap((path, index) => {
        const style = getComputedStyle(path);
        sample.clearRect(0, 0, 1, 1);
        sample.fillStyle = 'transparent';
        sample.fillStyle = style.stroke;
        sample.fillRect(0, 0, 1, 1);
        const visible = path.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          path.getTotalLength() > 0 && parseFloat(style.strokeWidth) > 0 &&
          Number(style.strokeOpacity) > 0 && sample.getImageData(0, 0, 1, 1).data[3] > 0;
        return visible ? [] : [index];
      });
    });
    expect(invisible, 'Invisible ' + direction + ' links').toEqual([]);
  }

  await page.locator('#pathfinder-toggle').click();
  await root.click();
  const effect = page.locator('.cascade-node-effects').getByText('Structural Failure', { exact: true });
  await effect.click();
  await expect(page.locator('#pathfinder-source')).toHaveValue('Flooding');
  await expect(page.locator('#pathfinder-target')).toHaveValue('Structural Failure');
  await expect(page.locator('#pathfinder-status')).toHaveText('Path: 1 hop');

  // An undirected search would incorrectly report one hop in both directions.
  await page.locator('#pathfinder-clear').click();
  await effect.click();
  await root.click();
  await expect(page.locator('#pathfinder-status')).toHaveText('Path: 2 hops');
});
