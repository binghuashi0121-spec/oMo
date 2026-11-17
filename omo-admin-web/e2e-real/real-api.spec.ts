import { mkdir } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test.use({ video: process.env.UI_RECORD_VIDEO === '1' ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });

test('real API login, data categories, telemetry, core pages and logout', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByText('当前为 Mock 交互原型')).toHaveCount(0);
  await expect(page.getByText('会话已过期', { exact: true })).toHaveCount(0);

  await page.getByPlaceholder('请输入管理员账号').fill('localadmin');
  await page.getByPlaceholder('请输入密码').fill('Local-Integration-A1');
  await page.getByRole('button', { name: '登录', exact: true }).click();

  const passwordDialog = page.getByRole('dialog', { name: '首次登录必须修改密码' });
  await expect(passwordDialog).toBeVisible();
  await passwordDialog.getByLabel('新密码', { exact: true }).fill('Local-Integration-B2');
  await passwordDialog.getByLabel('再次输入新密码', { exact: true }).fill('Local-Integration-B2');
  await passwordDialog.getByRole('button', { name: '修改密码并进入系统' }).click();

  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: '运营总览' })).toBeVisible();
  await expect(page.getByText('OM202608100001', { exact: true })).toBeVisible();
  await expect(page.locator('.metric-scope-note')).toContainText('已核实业务');
  await expect(page.locator('.command-metrics article').first().locator('strong')).toHaveText('0');
  await expect(page.locator('.overview-page .el-loading-mask')).toBeHidden();
  await expect(page.getByText('密码已修改，请妥善保管', { exact: true })).toBeHidden();
  await page.locator('.command-metrics .metric-card').first().hover();
  await expect.poll(() => page.locator('.command-metrics .metric-icon').first().evaluate(element => getComputedStyle(element).transform)).toBe('matrix(1.08, 0, 0, 1.08, 0, 0)');
  await page.mouse.move(700, 40);
  const evidence = process.env.UI_EVIDENCE_DIR || '../.oil-ui/data-trust-2026-11-10';
  await mkdir(evidence, { recursive: true });
  await page.setViewportSize({ width: 1721, height: 914 });
  await page.screenshot({ path: `${evidence}/overview-reference-size-isolated.png`, fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: `${evidence}/overview-1440-isolated.png`, fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `${evidence}/overview-1280-short-isolated.png`, fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const [menu, path, heading] of [
    ['车辆地图', '/map', '车辆地图'],
    ['订单管理', '/orders', '订单管理'],
    ['财务中心', '/finance', '财务中心'],
    ['系统诊断', '/system', '系统诊断'],
  ] as const) {
    if (path === '/system') await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('menuitem', { name: menu }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} horizontal overflow`).toBe(true);
    if (path === '/map') {
      await expect(page.locator('.patrol-card')).toHaveCount(2);
      await expect(page.locator('.patrol-card .data-category-tag').first()).toHaveText('测试');
      await page.getByRole('button', { name: '车辆详情', exact: true }).click();
      await expect(page.locator('#patrol-detail')).toContainText('通信');
      await page.screenshot({ path: `${evidence}/map-1440-isolated.png`, animations: 'disabled' });
      await page.setViewportSize({ width: 1280, height: 720 });
      const mapBounds = await page.locator('.fleet-map-stage').boundingBox();
      expect(mapBounds!.height).toBeGreaterThanOrEqual(240);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${evidence}/map-1280-short-isolated.png`, animations: 'disabled' });
      await page.getByRole('button', { name: '收起车辆带', exact: true }).click();
      await expect(page.locator('#patrol-dock')).toBeHidden();
      await page.getByRole('button', { name: '展开车辆带', exact: true }).click();
      await page.setViewportSize({ width: 1440, height: 900 });
    } else if (path === '/orders') {
      await expect(page.locator('.order-table .data-category-tag').first()).toHaveText('测试');
      await page.locator('.category-select').click();
      await page.getByRole('option', { name: '已核实业务', exact: true }).click();
      await expect(page.getByText('暂无已核实业务订单', { exact: true })).toBeVisible();
      await expect(page.locator('.category-breakdown')).toContainText('测试');
      await page.screenshot({ path: `${evidence}/orders-business-empty-1440-isolated.png`, fullPage: true, animations: 'disabled' });
      await page.locator('.category-select').click();
      await page.getByRole('option', { name: '全部分类', exact: true }).click();
      await expect(page.locator('.order-table .data-category-tag')).toHaveCount(2);
      await page.screenshot({ path: `${evidence}/orders-1440-isolated.png`, fullPage: true, animations: 'disabled' });
      await page.getByRole('button', { name: '详情', exact: true }).first().click();
      await page.getByPlaceholder('追加一条内部备注，保存后不覆盖历史内容').fill('本轮接口删除隔离验收');
      await page.getByRole('button', { name: '追加备注', exact: true }).click();
      const note = page.locator('.el-timeline-item').filter({ hasText: '本轮接口删除隔离验收' });
      await expect(note).toBeVisible();
      await note.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '删除内部备注' })).toBeVisible();
      await page.screenshot({ path: `${evidence}/order-note-delete-confirm-isolated.png`, animations: 'disabled' });
      await page.getByRole('button', { name: '确认删除', exact: true }).click();
      await expect(note).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: '删除内部备注' })).toBeHidden();
      await page.getByRole('dialog', { name: '订单详情', exact: true }).getByRole('button', { name: '关闭此对话框', exact: true }).click();
    } else if (path === '/finance') {
      await expect(page.getByText('暂无已核实业务结算', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('未对账', { exact: true })).toBeVisible();
      await expect(page.locator('.cash-panel')).toContainText('账单确认金额 —');
      await page.screenshot({ path: `${evidence}/finance-1440-isolated.png`, fullPage: true, animations: 'disabled' });
    } else if (path === '/system') {
      await expect(page.getByRole('heading', { name: '基础服务检查' })).toBeVisible();
      await expect(page.getByRole('heading', { name: '车辆通信', exact: true })).toBeVisible();
      await expect(page.locator('.page-stack > :first-child')).toHaveCSS('animation-name', 'none');
      const serviceIcon = page.locator('.health-component-icon').first();
      await serviceIcon.hover();
      await expect(serviceIcon).toHaveCSS('transition-duration', '0s');
      await expect(serviceIcon).toHaveCSS('transform', 'none');
      await page.mouse.move(700, 40);
      await page.screenshot({ path: `${evidence}/system-1440-isolated.png`, fullPage: true, animations: 'disabled' });
    }
    if (path !== '/map') {
      await page.setViewportSize({ width: 1280, height: 720 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} short window overflow`).toBe(true);
      await page.screenshot({ path: `${evidence}/${path.slice(1)}-1280-short-isolated.png`, fullPage: true, animations: 'disabled' });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  }

  await page.locator('.user-button').click();
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
});
