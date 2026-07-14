## Tests created

- `localhost-5173-2026-07-21-18-18/signup-add-to-cart-checkout/signup-add-to-cart-checkout.spec.ts`

## Scenario covered

A brand-new customer:
1. Signs up with a unique name (`Priya Ashworth <timestamp>`) and unique email (`priya.ashworth.<timestamp>@example.com`), password `password123`.
2. Is logged in automatically after signup and lands on the Shop page.
3. Adds 1 unit of "Ceramic Pour-Over Coffee Set" ($34.00) to the cart from the Shop page.
4. Navigates to the Cart page and verifies the item, price, quantity, and total ($34.00).
5. Completes checkout.
6. Is redirected to "My Orders", where the new order is verified to have status "pending", the correct item ("1× Ceramic Pour-Over Coffee Set"), and the correct total ($34.00).

### Assertions

- Nav account badge shows the new user's name after signup.
- "Shop" heading visible post-signup (redirect confirmation).
- "Added to cart." confirmation message and cart badge count (`Cart (1)`).
- Cart page: item name, unit price, quantity, and cart total.
- Post-checkout redirect to `/orders`, success banner text.
- Order row (located dynamically via the order ID parsed from the success banner, since order IDs are timestamp-based) shows item line, total, and status badge "pending".

## Verification

Ran `npx playwright test signup-add-to-cart-checkout.spec.ts` — **1 passed, 0 failed, 0
flaky, 0 skipped**, on the first attempt. To reproduce, run that same command from the repo
root.

## Notes

- Browser state was reset before exploration to guarantee a genuinely first-time/logged-out visitor, matching the scenario's "brand-new customer" premise. The written spec also runs in its own fresh browser context (no leftover cookies/storage), so no extra setup was needed.
- Order IDs (e.g. `order-1784672361795`) are generated at checkout time and can't be predicted in advance, so the test extracts the ID from the success banner text and uses it to build the `order-row-*` / `order-status-*` test-id locators — this is a supported, stable pattern (test IDs are still used, just parameterized by a runtime value already visible to the test).
- All locators used stable `data-testid` attributes present on the elements or a close product-card/cart-row/order-row ancestor. No `NL-WEBT-TODO` items were needed — no missing or misplaced test IDs were encountered.
- No assumptions required questions to the user; the "unique name and email" requirement was satisfied by appending `Date.now()` to a fixed base name/email.
