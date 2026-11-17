import { expect, test, type Page } from '@playwright/test';

async function openPatrol(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('请输入管理员账号').fill('admin');
  await page.getByPlaceholder('请输入密码').fill('123456');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('menuitem', { name: '车辆地图' }).click();
  await expect(page.locator('.patrol-card')).toHaveCount(4);
  await expect(page.locator('.patrol-card.is-selected')).toContainText('OMO-0008');
}

test('mouse and keyboard selection, dock and map stay linked', async ({ page }, testInfo) => {
  await openPatrol(page);
  await page.screenshot({ path: testInfo.outputPath('patrol-default.png'), animations: 'disabled' });
  const selected = page.locator('.patrol-card.is-selected');
  await page.getByRole('button', { name: '查看车辆 OMO-0008', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(selected).toContainText('OMO-0012');
  await expect(page.locator('.fallback-marker.selected')).toHaveAttribute('aria-label', /^查看车辆 OMO-0012，/);
  await page.keyboard.press('End');
  await expect(selected).toContainText('OMO-0019');
  await expect(page.getByRole('button', { name: '下一辆车' })).toBeDisabled();
  await page.getByRole('button', { name: '上一辆车' }).click();
  await expect(selected).toContainText('OMO-0016');
  await page.getByRole('button', { name: '收起车辆带', exact: true }).first().click();
  await expect(page.locator('#patrol-dock')).toBeHidden();
  const marker = page.locator('.fallback-marker[aria-label^="查看车辆 OMO-0008，"]');
  await marker.click();
  await expect(page.locator('#patrol-dock')).toBeVisible();
  await expect(selected).toContainText('OMO-0008');
  await expect(marker.locator('.fallback-marker-label')).toBeVisible();
  await marker.click();
  await expect(marker.locator('.fallback-marker-label')).toHaveCount(0);
  await expect(selected).toContainText('OMO-0008');
});

test('detail and refresh error keep the dock and map inside the viewport', async ({ page }, testInfo) => {
  await openPatrol(page);
  const map = page.locator('.fleet-map-stage');
  const originalHeight = (await map.boundingBox())!.height;
  await page.getByRole('button', { name: '查看车辆 OMO-0016', exact: true }).click();
  await page.getByRole('button', { name: '车辆详情', exact: true }).click();
  await expect(page.locator('#patrol-detail')).toBeVisible();
  await expect.poll(async () => (await map.boundingBox())!.height).toBeLessThan(originalHeight - 20);
  await expect.poll(async () => (await page.locator('.patrol-workspace').boundingBox())!.y + (await page.locator('.patrol-workspace').boundingBox())!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await expect(page.getByRole('button', { name: '模拟控制', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('patrol-expanded.png'), fullPage: true });
  await page.evaluate(() => sessionStorage.setItem('omo-admin-test-fail-map-once', '1'));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('.stale-notice')).toBeVisible();
  await expect.poll(async () => { const marker = (await page.locator('.fallback-marker.selected').boundingBox())!; const notice = (await page.locator('.stale-notice').boundingBox())!; return marker.y - notice.y - notice.height; }).toBeGreaterThan(4);
  await expect.poll(async () => (await page.locator('.patrol-workspace').boundingBox())!.y + (await page.locator('.patrol-workspace').boundingBox())!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await expect.poll(async () => (await map.boundingBox())!.height).toBeGreaterThanOrEqual(240);
  await page.getByRole('button', { name: '立即重试' }).click();
  await expect(page.locator('.stale-notice')).toHaveCount(0);
});

test('light effects run once, can be disabled, and respect reduced motion', async ({ page }, testInfo) => {
  await openPatrol(page);
  await page.getByRole('button', { name: '查看车辆 OMO-0012', exact: true }).click();
  await expect(page.locator('.map-ambient-sweep')).toHaveCount(1);
  await expect(page.locator('.patrol-route-light, .fallback-route, .sdk-route-outline, .sdk-route-overlay')).toHaveCount(0);
  await expect.poll(() => page.locator('.map-ambient-sweep').evaluate(element => element.getAnimations({ subtree: true }).some(animation => animation.playState === 'running'))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('patrol-selection.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭特效' }).click();
  await expect(page.locator('.map-ambient-sweep')).toHaveCount(0);
  await expect(page.locator('.patrol-route-light')).toHaveCount(0);
  await page.getByRole('button', { name: '下一辆车' }).click();
  await expect(page.locator('.patrol-card.is-selected')).toContainText('OMO-0016');
  await page.getByRole('button', { name: '开启特效' }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.fleet-map-page')).not.toHaveClass(/motion-enabled/);
  await expect(page.locator('.map-ambient-sweep')).toHaveCount(0);
  await page.getByRole('button', { name: '上一辆车' }).click();
  await expect(page.locator('.patrol-card.is-selected')).toContainText('OMO-0012');
});

test('diagnostics roundtrip preserves scenic, filter, selected vehicle and detail', async ({ page }) => {
  await openPatrol(page);
  await page.locator('.topbar .el-select').click();
  await page.getByRole('option', { name: /湖畔示范景区/ }).click();
  await page.getByRole('button', { name: '查看异常车辆（1台）', exact: true }).click();
  await expect(page.locator('.patrol-card')).toHaveCount(1);
  await expect(page.locator('.patrol-card.is-selected')).toContainText('DEMO-02');
  await page.getByRole('button', { name: '车辆详情', exact: true }).click();
  await expect(page.getByText('未提供故障详情')).toBeVisible();
  await page.locator('.fallback-marker.selected').click();
  await expect(page.locator('.fallback-marker.selected .marker-age')).toContainText('上报');
  await page.locator('.fallback-marker.selected').click();
  await expect(page.locator('.fallback-marker.selected .fallback-marker-label')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '查看上报位置', exact: true })).toBeVisible();
  await expect(page.locator('.fleet-freshness')).toContainText('列表');
  await page.getByRole('link', { name: '服务待检查', exact: true }).click();
  await expect(page).toHaveURL(/\/system$/);
  await page.getByRole('menuitem', { name: '车辆地图' }).click();
  await expect(page.locator('.map-watermark')).toHaveText('湖畔示范');
  await expect(page.locator('.patrol-card')).toHaveCount(1);
  await expect(page.locator('.patrol-card.is-selected')).toContainText('DEMO-02');
  await expect(page.getByRole('button', { name: '收起详情', exact: true })).toBeVisible();
  await expect(page.getByText('未提供故障详情')).toBeVisible();
});


test('floating dock and map attribution remain usable in a short window', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 720 });
  await openPatrol(page);
  const dock = page.locator('#patrol-dock');
  await expect.poll(async () => (await dock.boundingBox())!.height).toBe(176);
  await expect.poll(async () => { const box = (await dock.boundingBox())!; return page.viewportSize()!.height - box.y - box.height; }).toBeCloseTo(16, 1);
  const selected = (await page.locator('.patrol-card.is-selected').boundingBox())!;
  expect(selected.width).toBeGreaterThanOrEqual(360);
  await page.getByRole('button', { name: '车辆详情', exact: true }).click();
  await expect.poll(async () => (await dock.boundingBox())!.height).toBe(280);
  const map = (await page.locator('.fleet-map-stage').boundingBox())!;
  const watermark = (await page.locator('.map-watermark').boundingBox())!;
  expect(map.height).toBeGreaterThanOrEqual(240);
  expect(watermark.y + watermark.height).toBeLessThan((await dock.boundingBox())!.y);
  await expect(page.getByRole('button', { name: '模拟控制', exact: true })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('patrol-short.png'), animations: 'disabled' });
  await expect.poll(async () => { const selected = (await page.locator('.patrol-card.is-selected').boundingBox())!; const strip = (await page.locator('.patrol-strip').boundingBox())!; return selected.x - strip.x; }).toBeGreaterThanOrEqual(0);
});
