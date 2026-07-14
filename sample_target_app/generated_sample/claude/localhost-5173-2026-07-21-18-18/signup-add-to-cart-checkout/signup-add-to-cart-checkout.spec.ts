import { test, expect } from '@playwright/test';

test('new customer signs up, adds an item to cart, and completes checkout', async ({ page }) => {
  const uniqueSuffix = Date.now();
  const fullName = `Priya Ashworth ${uniqueSuffix}`;
  const email = `priya.ashworth.${uniqueSuffix}@example.com`;
  const password = 'password123';

  await page.goto('/signup');

  await page.getByTestId('signup-name').fill(fullName);
  await page.getByTestId('signup-email').fill(email);
  await page.getByTestId('signup-password').fill(password);
  await page.getByTestId('signup-confirm-password').fill(password);
  await page.getByTestId('signup-submit').click();

  // Signing up logs the new customer in and redirects to the Shop page.
  await expect(page.getByTestId('nav-account')).toHaveText(`${fullName} · customer`);
  await expect(page.getByRole('heading', { name: 'Shop', level: 1 })).toBeVisible();

  const coffeeSetCard = page.getByTestId('product-card-prod-coffee-set');
  await expect(coffeeSetCard).toContainText('Ceramic Pour-Over Coffee Set');
  await page.getByTestId('product-add-prod-coffee-set').click();

  await expect(coffeeSetCard.getByText('Added to cart.')).toBeVisible();
  await expect(page.getByTestId('nav-cart')).toHaveText('Cart (1)');

  await page.getByTestId('nav-cart').click();
  await expect(page.getByRole('heading', { name: 'Your cart', level: 1 })).toBeVisible();

  const cartRow = page.getByTestId('cart-item-prod-coffee-set');
  await expect(cartRow).toContainText('Ceramic Pour-Over Coffee Set');
  await expect(cartRow).toContainText('$34.00');
  await expect(page.getByTestId('cart-qty-prod-coffee-set')).toHaveValue('1');
  await expect(page.getByRole('heading', { name: 'Total: $34.00', level: 1 })).toBeVisible();

  await page.getByTestId('cart-checkout').click();

  // Checkout redirects to My Orders and shows the new order.
  await expect(page).toHaveURL(/\/orders$/);
  const banner = page.getByTestId('order-success-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('placed successfully');

  const bannerText = await banner.innerText();
  const orderIdMatch = bannerText.match(/order-\d+/);
  expect(orderIdMatch).not.toBeNull();
  const orderId = orderIdMatch![0];

  const orderRow = page.getByTestId(`order-row-${orderId}`);
  await expect(orderRow).toContainText('1× Ceramic Pour-Over Coffee Set');
  await expect(orderRow).toContainText('$34.00');
  await expect(page.getByTestId(`order-status-${orderId}`)).toHaveText('pending');
});
