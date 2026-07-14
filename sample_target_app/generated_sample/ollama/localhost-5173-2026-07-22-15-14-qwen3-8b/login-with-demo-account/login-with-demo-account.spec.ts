import { test, expect } from '@playwright/test';

test('login-with-demo-account', async ({ page }) => {
  // Navigate to login page
  await page.goto('http://localhost:5173/login');

  // Fill login form
  await page.fill('input[type="email"]', 'customer@northwind.test');
  await page.fill('input[type="password"]', 'customer123');

  // Submit form
  await page.click('role=button[name="Log in"]');

  // Verify landing on storefront
  await expect(page).toHaveURL('http://localhost:5173');

  // Verify storefront elements are present
  await expect(page.locator('text=Casey Customer · customer')).toBeVisible();
  await expect(page.locator('role=button[name="Log out"]')).toBeVisible();
  await expect(page.locator('text=Ceramic Pour-Over Coffee Set')).toBeVisible();
});