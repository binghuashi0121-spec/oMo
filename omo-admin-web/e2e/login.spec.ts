import { expect, test } from '@playwright/test';

test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } });

test('login layout remains usable at the requested desktop and mobile sizes', async ({ page }, testInfo) => {
  const sizes = [
    [3840, 1800], [1440, 900], [1680, 900], [1721, 914], [1920, 1080], [1280, 720], [1024, 768], [390, 844],
  ];
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  for (const [width, height] of sizes) {
    await page.setViewportSize({ width: width!, height: height! });
    const submit = page.getByRole('button', { name: '登录', exact: true });
    await expect(submit).toBeInViewport();
    await expect(page.getByLabel('管理员账号', { exact: true })).toBeInViewport();
    await expect(page.getByLabel('密码', { exact: true })).toBeInViewport();
    const layout = await page.evaluate(() => ({
      viewportWidth: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      inputHeight: document.querySelector('.login-form .el-input__wrapper')!.getBoundingClientRect().height,
      buttonHeight: document.querySelector('.login-submit')!.getBoundingClientRect().height,
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.viewportWidth);
    if (width! >= 1100) {
      const ratio = await page.evaluate(() => {
        const car = document.querySelector('.login-vehicle')!.getBoundingClientRect();
        const platform = document.querySelector('.login-platform')!.getBoundingClientRect();
        return car.width / platform.width;
      });
      expect(ratio).toBeGreaterThan(.55);
      expect(ratio).toBeLessThan(.59);
    }
    expect(layout.inputHeight).toBe(56);
    expect(layout.buttonHeight).toBe(58);
    await expect(page.locator('.login-visual')).toBeVisible({ visible: width! > 900 });
    await page.screenshot({ path: testInfo.outputPath(`login-${width}x${height}.png`), animations: 'disabled' });
  }

  await page.getByLabel('密码', { exact: true }).focus();
  await page.setViewportSize({ width: 390, height: 480 });
  await page.getByRole('button', { name: '登录', exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeInViewport();
});

test('login supports validation, password visibility, keyboard retry, redirect and logout', async ({ page }) => {
  await page.goto('/login?redirect=/orders');
  const submit = page.getByRole('button', { name: '登录', exact: true });
  const password = page.getByLabel('密码', { exact: true });
  await submit.click();
  await expect(page.getByText('请输入账号和密码', { exact: true })).toBeVisible();

  await page.getByLabel('管理员账号', { exact: true }).fill('admin');
  await password.fill('123');
  await page.locator('.el-input__password').click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.locator('.el-input__password').click();
  await expect(password).toHaveAttribute('type', 'password');
  await password.press('Enter');
  await expect(page.getByText('演示模式：请输入 admin 和至少 6 位密码', { exact: true })).toBeVisible();
  await expect(submit).toBeEnabled();
  await password.fill('123456');
  await password.press('Enter');
  await expect(page).toHaveURL(/\/orders$/);

  await expect(page.getByRole('heading', { name: '订单管理', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('min-width', '1280px');
  await expect(page.locator('.sidebar')).toHaveCSS('position', 'fixed');
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
});

test('login respects reduced motion while retaining keyboard focus', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
  const motion = await page.locator('.login-orbit-light').evaluate(element => getComputedStyle(element).animationName);
  expect(motion).toBe('none');
  await expect(page.locator('.login-float-location')).toHaveCSS('animation-name', 'none');
  await page.getByLabel('管理员账号', { exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('密码', { exact: true })).toBeFocused();
  await expect(page.locator('.login-form .el-input__wrapper.is-focus')).toBeVisible();
});

test.describe('login entrance and interaction evidence', () => {
  test('plays the entrance once and exposes focus and button feedback', async ({ page }, testInfo) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
    await page.locator('.login-orbit-light').evaluate(async (element) => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });
    await page.getByLabel('管理员账号', { exact: true }).focus();
    await expect(page.locator('.login-form .el-input__wrapper.is-focus')).toBeVisible();
    await page.getByLabel('密码', { exact: true }).fill('123456');
    await page.locator('.el-input__password').click();
    await expect(page.getByLabel('密码', { exact: true })).toHaveAttribute('type', 'text');
    await page.locator('.el-input__password').click();
    const submit = page.getByRole('button', { name: '登录', exact: true });
    await submit.hover();
    await expect(submit).not.toHaveCSS('box-shadow', 'none');
    const float = page.locator('.login-float-location');
    const initialBox = (await float.boundingBox())!;
    const initialWidth = initialBox.width;
    await page.mouse.move(initialBox.x + initialBox.width / 2, initialBox.y + initialBox.height / 2);
    await expect.poll(async () => (await float.boundingBox())!.width / initialWidth).toBeCloseTo(1.1, 2);
    await expect(float).toHaveCSS('animation-play-state', 'paused');
    await page.screenshot({ path: testInfo.outputPath('login-float-hover.png') });
  });
});
