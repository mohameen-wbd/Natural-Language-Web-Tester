## Tests created

- `localhost-5173-2026-07-21-18-18/employee-sets-keyboard-stock-to-zero/employee-sets-keyboard-stock-to-zero.spec.ts`

## Scenario covered

1. Logs in as the employee demo account (`employee@northwind.test` / `employee123`).
2. Confirms login by checking the nav account badge shows "Evan Employee · employee".
3. Navigates to Admin > Inventory.
4. Sets the "Wireless Mechanical Keyboard" stock input to 0 and clicks Save.
5. Verifies the Inventory row updates: stock input value is `0` and the row shows "Out of stock".
6. Navigates to the Shop page.
7. Verifies the "Wireless Mechanical Keyboard" product card shows an "Out of stock" badge and its "Add to cart" button is disabled.

## Verification

Ran `npx playwright test employee-sets-keyboard-stock-to-zero.spec.ts` — **1 passed, 0 failed,
0 flaky, 0 skipped**, on the first attempt. To reproduce, run that same command from the repo
root.

## Notes

- All locators used stable `data-testid` attributes (`inventory-row-prod-keyboard`, `inventory-stock-input-prod-keyboard`, `inventory-save-prod-keyboard`, `product-card-prod-keyboard`, `product-stock-badge-prod-keyboard`, `product-add-prod-keyboard`), scoped from the product/row card where appropriate. No `NL-WEBT-TODO` items were needed.
- This test mutates shared inventory data (sets the keyboard's stock to 0), which is inherent to the requested scenario. It's idempotent — re-running it re-sets stock to 0 and re-verifies the same outcome — but note that other tests/manual exploration against this same running app instance will now see the keyboard as out of stock until stock is manually restored.
- No assumptions required questions to the user; demo credentials were taken directly from the login page's listed demo accounts.
