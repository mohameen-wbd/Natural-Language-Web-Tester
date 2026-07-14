# Login Flow Test

- **Tested scenario**: Logged in with demo customer account (`customer@northwind.test / customer123`) and confirmed landing on the storefront.
- **Assertions verified**:
  - Redirected to `http://localhost:5173` after login
  - Storefront elements (`Casey Customer · customer`, product headings, cart/logout buttons) were visible
- **No unresolved TODOs** in locators
- **Assumptions**:
  - Used `input[type='email']`/`input[type='password']` selectors (stable)
  - `role=button[name="Log in"]` is the correct submit element
  - No additional browser state preconditions needed (test starts fresh)

✅ All assertions passed in `localhost-5173-2026-07-22-15-14/login-with-demo-account/login-with-demo-account.spec.ts`