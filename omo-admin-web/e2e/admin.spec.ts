import { mkdir } from 'node:fs/promises';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

async function captureEvidence(page: Page, name: string) {
  const directory = process.env.UI_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}-isolated.png`, fullPage: true, animations: 'disabled' });
}

async function login(page: Page, testInfo?: TestInfo) {
  await page.goto('/login');
  await expect(page.getByRole('img', { name: 'oMo共享车' })).toBeVisible();
  await expect(page.locator('[data-icon="user"]')).toBeVisible();
  await expect(page.locator('[data-icon="lock"]')).toBeVisible();
  if (testInfo) await page.screenshot({ path: testInfo.outputPath('login.png'), fullPage: true, animations: 'disabled' });
  await page.getByPlaceholder('请输入管理员账号').fill('admin');
  await page.getByPlaceholder('请输入密码').fill('123456');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: '运营总览', exact: true })).toBeVisible();
  await expect(page.locator('.command-metrics article').first().locator('strong')).toHaveText('0');
  await expect(page.getByText('OM202608100001', { exact: true })).toBeVisible();
  await expect(page.locator('.overview-page .el-loading-mask')).toBeHidden();
  if (testInfo) await page.screenshot({ path: testInfo.outputPath('overview.png'), fullPage: true, animations: 'disabled' });
  await Promise.all([
    page.waitForURL(/\/map$/),
    page.getByRole('menuitem', { name: '车辆地图' }).click(),
  ]);
}

async function navigateByMenu(page: Page, name: string, path: RegExp) {
  await Promise.all([
    page.waitForURL(path),
    page.getByRole('menuitem', { name }).click(),
  ]);
}

test('login, scenic switching, map filter and logout', async ({ page }, testInfo) => {
  await login(page, testInfo);
  await expect(page.getByRole('heading', { name: '车辆地图', exact: true })).toBeVisible();
  await expect(page.locator('.sidebar').getByRole('img', { name: 'oMo共享车' })).toBeVisible();
  await expect(page.getByText('底图未连接，显示位置示意')).toBeVisible();
  await expect(page.getByLabel('车辆状态图例')).toContainText('可用');
  await expect(page.locator('.fleet-freshness')).toBeVisible();
  await expect(page.locator('.fallback-marker .vehicle-marker-image').first()).toBeVisible();
  await page.locator('.topbar .scope-control .el-select').click();
  await page.getByRole('option', { name: /湖畔示范景区/ }).click();
  await expect(page.locator('.map-watermark').filter({ hasText: '湖畔示范' })).toBeVisible();
  await page.getByPlaceholder('搜索车辆').fill('DEMO-01');
  await expect(page.getByText('DEMO-01', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('map.png'), fullPage: true, animations: 'disabled' });
  await page.locator('.user-button').click();
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('order detail and append-only internal note', async ({ page }) => {
  await login(page);
  await navigateByMenu(page, '订单管理', /\/orders$/);
  await expect(page.getByText('当前页进行中', { exact: true })).toBeVisible();
  await expect(page.getByText('当前页已完成', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '详情' }).first().click();
  await expect(page.getByRole('heading', { name: /OM2026/ })).toBeVisible();
  await captureEvidence(page, 'order-detail');
  await page.getByPlaceholder('追加一条内部备注，保存后不覆盖历史内容').fill('Playwright 追加备注验收');
  await page.getByRole('button', { name: '追加备注' }).click();
  await expect(page.getByText('Playwright 追加备注验收')).toBeVisible();
  const note = page.locator('.el-timeline-item').filter({ hasText: 'Playwright 追加备注验收' });
  await note.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '删除内部备注' })).toContainText('删除后无法恢复');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(note).toBeVisible();
  await note.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByText('暂无内部备注', { exact: true })).toBeVisible();
});

test('finance adjustment and reversal remain ledger based', async ({ page }) => {
  await login(page);
  await navigateByMenu(page, '财务中心', /\/finance$/);
  await expect(page.locator('.finance-boundary-note')).toHaveCount(0);
  await expect(page.getByText('业务有效应收', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '详情' }).first().click();
  await expect(page.getByRole('button', { name: '新增人工调账' })).toBeVisible();
  await captureEvidence(page, 'settlement-detail');
  await page.getByRole('button', { name: '新增人工调账' }).click();
  await page.locator('.el-dialog .el-input-number input').fill('1.00');
  await page.locator('.el-dialog textarea').fill('Playwright 调账验收');
  await captureEvidence(page, 'adjustment-form');
  await page.getByRole('button', { name: '下一步：二次确认' }).click();
  await expect(page.getByRole('button', { name: '确认新增流水' })).toBeVisible();
  await captureEvidence(page, 'adjustment-confirm');
  await page.getByRole('button', { name: '确认新增流水' }).click();
  await expect(page.getByText('Playwright 调账验收')).toBeVisible();
  await page.locator('.adjustment-item').filter({ hasText: 'Playwright 调账验收' }).getByRole('button', { name: '撤销' }).click();
  await page.locator('.el-message-box__input input').fill('Playwright 撤销流水验收');
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: '确认撤销' }).click();
  await expect(page.getByText('Playwright 撤销流水验收')).toBeVisible();
  await expect(page.getByText('已撤销').last()).toBeVisible();
});

test('system degraded and critical scenarios are explicit', async ({ page }) => {
  await login(page);
  await navigateByMenu(page, '系统诊断', /\/system$/);
  await page.getByRole('button', { name: '故障' }).click();
  await expect(page.getByText('核心服务故障，请立即处理').first()).toBeVisible();
  await expect(page.getByText('Broker 已断开', { exact: true })).toBeVisible();
  const incidentDetails = page.locator('.diagnostic-events .incident-followup').first();
  await expect(incidentDetails.locator('p').first()).toBeHidden();
  await incidentDetails.locator('summary').click();
  await expect(incidentDetails.locator('p').first()).toBeVisible();
  await page.getByRole('button', { name: '降级' }).click();
  await expect(page.getByText('系统可用，但存在需要关注的异常').first()).toBeVisible();
});

test('expired session returns to login with a clear notice', async ({ page }) => {
  await login(page);
  await page.evaluate(() => window.dispatchEvent(new Event('omo-admin-session-expired')));
  await expect(page).toHaveURL(/\/login\?.*expired=1/);
  await expect(page.getByText('会话已过期', { exact: true })).toBeVisible();
});

test('rapid scenic switching never restores an older scenic response', async ({ page }) => {
  await login(page);
  await expect(page.getByText('OMO-0008', { exact: true }).first()).toBeVisible();
  await page.evaluate(() => {
    sessionStorage.setItem('omo-admin-test-map-delay-lakeside-demo', '600');
    sessionStorage.setItem('omo-admin-test-map-delay-tianmashan', '40');
  });

  await page.locator('.topbar .scope-control .el-select').click();
  await page.getByRole('option', { name: /湖畔示范景区/ }).click();
  await page.locator('.topbar .scope-control .el-select').click();
  await page.getByRole('option', { name: '天马山景区', exact: true }).click();
  await expect(page.locator('.map-watermark').filter({ hasText: '天马山' })).toBeVisible();
  await page.waitForTimeout(700);
  await expect(page.getByText('OMO-0008', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('DEMO-01', { exact: true })).toHaveCount(0);
});

test('refresh failure keeps cached map data and supports retry', async ({ page }) => {
  await login(page);
  await expect(page.locator('.vehicle-list-item')).toHaveCount(4);
  await page.evaluate(() => sessionStorage.setItem('omo-admin-test-fail-map-once', '1'));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByText(/当前展示上次成功数据/)).toBeVisible();
  await expect(page.locator('.vehicle-list-item')).toHaveCount(4);
  await page.getByRole('button', { name: '立即重试' }).click();
  await expect(page.locator('.stale-notice')).toHaveCount(0);
});

test('desktop layouts remain readable without overlapping table columns', async ({ page }, testInfo) => {
  await login(page);
  for (const route of ['orders', 'finance', 'system'] as const) {
    await page.goto(`/${route}`);
    await expect(page.locator('.page-data-state')).toBeVisible();
    await expect(page.locator('.topbar .scope-control .el-select')).toContainText(/天马山景区|全部景区/);
    if (route === 'orders') await expect(page.locator('.order-table .el-table__row').first()).toBeVisible();
    if (route === 'finance') await expect(page.getByText('暂无已核实业务结算', { exact: true }).first()).toBeVisible();
    if (route === 'system') await expect(page.locator('.health-card').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${route} horizontal overflow`).toBe(true);
    await page.waitForTimeout(350);
    await page.screenshot({ path: testInfo.outputPath(`${route}.png`), fullPage: true, animations: 'disabled' });
  }

  await page.goto('/orders');
  const headers = await page.locator('.order-table th:visible').evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, text: element.textContent?.trim() || '' };
  }));
  for (let index = 1; index < headers.length; index += 1) {
    expect(headers[index - 1].right, `${headers[index - 1].text} overlaps ${headers[index].text}`).toBeLessThanOrEqual(headers[index].left + 1);
  }
  await page.locator('.user-button').focus();
  const focusStyle = await page.locator('.user-button').evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(focusStyle).not.toBe('none');
});

test('map list, selected detail and collapse remain linked', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: '查看车辆 OMO-0008', exact: true }).click();
  await expect(page.locator('.patrol-card.is-selected')).toContainText('OMO-0008');
  await expect(page.locator('.fallback-marker.selected')).toHaveAttribute('aria-label', /^查看车辆 OMO-0008，/);
  await page.getByRole('button', { name: '车辆详情', exact: true }).click();
  await expect(page.locator('.patrol-detail-wrap')).toHaveClass(/open/);
  await page.getByRole('button', { name: '收起详情', exact: true }).click();
  await page.getByRole('button', { name: '收起车辆带', exact: true }).first().click();
  await expect(page.locator('#patrol-dock')).toBeHidden();
  await page.getByRole('button', { name: '展开车辆带' }).click();
  await expect(page.locator('#patrol-dock')).toBeVisible();
  await page.getByPlaceholder('搜索车辆').fill('no-match');
  await expect(page.getByText('没有匹配车辆')).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.locator('.vehicle-list-item')).toHaveCount(4);
  await page.getByRole('button', { name: '查看异常车辆（2台）', exact: true }).click();
  await expect(page.locator('.vehicle-list-item')).toHaveCount(2);
  await expect(page.locator('.vehicle-list-item').last()).toContainText('OMO-0019');
  await expect(page.locator('.fallback-marker')).toHaveCount(2);
});

test('sidebar geometry and icons stay stable across navigation', async ({ page }) => {
  await login(page);
  const measure = () => page.locator('.sidebar').evaluate(sidebar => {
    const rectangle = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { sidebar: rectangle(sidebar), logo: rectangle(sidebar.querySelector('.brand-logo')!), mapIcon: rectangle(sidebar.querySelector('[data-icon="map-pin"]')!), background: getComputedStyle(sidebar).background };
  });
  await page.mouse.move(900, 100);
  await expect(page.locator('.sidebar [data-icon="map-pin"]')).toHaveCSS('transform', 'none');
  const expected = await measure();
  for (const [name, path] of [['运营总览', /\/overview$/], ['订单管理', /\/orders$/], ['车辆地图', /\/map$/]] as const) {
    await navigateByMenu(page, name, path);
    await page.mouse.move(900, 100);
    await expect.poll(measure).toEqual(expected);
  }
});
