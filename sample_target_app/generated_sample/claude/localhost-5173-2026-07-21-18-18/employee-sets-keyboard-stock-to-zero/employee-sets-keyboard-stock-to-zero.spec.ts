import { test, expect } from '@playwright/test';

test('employee sets product stock to 0 and Shop page reflects out-of-stock state', async ({ page }) => {
  await page.goto('/login');

  await page.getByTestId('login-email').fill('employee@northwind.test');
  await page.getByTestId('login-password').fill('employee123');
  await page.getByTestId('login-submit').click();

  await expect(page.getByTestId('nav-account')).toHaveText('Evan Employee · employee');

  await page.getByTestId('nav-inventory').click();
  await expect(page.getByRole('heading', { name: 'Inventory', level: 1 })).toBeVisible();

  const inventoryRow = page.getByTestId('inventory-row-prod-keyboard');
  await expect(inventoryRow).toContainText('Wireless Mechanical Keyboard');

  const stockInput = page.getByTestId('inventory-stock-input-prod-keyboard');
  await stockInput.fill('0');
  await page.getByTestId('inventory-save-prod-keyboard').click();

  await expect(stockInput).toHaveValue('0');
  await expect(inventoryRow).toContainText('Out of stock');

  await page.getByTestId('nav-shop').click();
  await expect(page.getByRole('heading', { name: 'Shop', level: 1 })).toBeVisible();

  const keyboardCard = page.getByTestId('product-card-prod-keyboard');
  await expect(keyboardCard.getByTestId('product-stock-badge-prod-keyboard')).toHaveText('Out of stock');
  await expect(keyboardCard.getByTestId('product-add-prod-keyboard')).toBeDisabled();
});
