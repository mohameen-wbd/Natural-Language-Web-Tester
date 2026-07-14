import { test, expect } from '@playwright/test';

test('Login with demo customer account', async ({ page }) => {
  await page.goto('http://localhost:5173/login');
  await page.fill('[placeholder="you@example.com"]', 'customer@northwind.test');
  await page.fill('[placeholder="••••••••"]', 'customer123');
  await page.click('button');
  expect(await page.url()).toBe('http://localhost:5173/');
});