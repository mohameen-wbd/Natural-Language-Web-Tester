# Northwind Goods (sample target app)

A small, static e-commerce app used as a real target for NL-WebT to explore and write tests
against. It has no backend — Vite + React + TypeScript + Radix UI Themes, with all "data"
seeded in memory and persisted to `localStorage` as you use it. There's real UI logic behind
it (validation, stock tracking, computed sales figures, role-based access), it just isn't
talking to a server.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
```

`npm run build` / `npm run preview` also work, for a production build.

## Demo accounts

The login page lists these too.

| Role | Email | Password |
|---|---|---|
| Customer | `customer@northwind.test` | `customer123` |
| Employee | `employee@northwind.test` | `employee123` |
| Admin | `admin@northwind.test` | `admin123` |

Or sign up as a new customer from scratch — new accounts always get the `customer` role.

## Roles and what they can do

- **Customer** — browse products, add to cart (bounded by real stock), check out, view their
  own order history. Only a customer can place an order — an employee/admin trying to add to
  cart gets a rejection message, not a crash.
- **Employee** — manage inventory (edit stock levels) and manage all orders (advance an order
  through `pending → shipped → delivered`, or cancel a pending one). Cannot see the sales
  dashboard or the customer list.
- **Admin** — everything an employee can do, plus the sales dashboard (revenue, order count,
  top products — all computed live from actual orders, not hardcoded) and the customer list
  (order count / lifetime spend per customer).

Visiting a page your role can't access redirects you instead of erroring — e.g. an employee
hitting `/admin/dashboard` bounces to `/`.

## User stories this app supports

These are the kinds of flows meant to be described in natural language and handed to NL-WebT:

1. A new visitor signs up, is logged in immediately, and can shop right away.
2. A returning customer logs in and sees their past orders.
3. A customer adds an item to their cart, can't add more than what's in stock, checks out, and
   sees the new order show up in "My Orders" as `pending`.
4. An employee marks a pending order as shipped, then later as delivered.
5. An employee updates a product's stock count and the storefront reflects it immediately
   (including going in and out of "Out of stock").
6. An admin checks the sales dashboard after a new order comes in and sees the revenue figures
   change accordingly.
7. An employee tries to reach the sales dashboard or the customer list and is redirected away.
8. Someone tries to log in with the wrong password, or sign up with an email that's already
   registered, and sees an inline error without losing what they'd typed.
9. A customer removes an item from their cart, sees the browser's native confirm dialog first,
   and the item stays put if they dismiss it instead of confirming.
10. An employee cancels a pending order via a native confirm dialog, same as above — the order
    is untouched if the dialog is dismissed.
11. A customer pays by card: they open `/checkout`, wait for the "Connecting to Northwind Pay…"
    spinner to clear, type a card number into the payment iframe, and only then can they place
    the order — the "Place order" button stays disabled until the iframe confirms a saved card.
12. A customer opens a past order's printable invoice, which loads in a brand-new tab (not the
    current one) with no nav bar, and shows the same order data.
13. Someone on the diagnostics page triggers an uncaught client-side error, and separately logs a
    console error and watches its counter increment — both are simulated on demand, not real bugs.
14. An employee uploads a product image (or a `.txt`/`.csv` file) on the inventory page and sees a
    preview of what was read, entirely client-side.
15. Below a 768px viewport, the desktop nav links disappear and a hamburger button reveals a
    mobile drawer with the same links instead.

## Routes

| Path | Who | Page |
|---|---|---|
| `/` | anyone | Storefront (browse + add to cart) |
| `/login`, `/signup` | anyone | Auth |
| `/cart` | customer | Cart (quick checkout, or "Pay by card" to `/checkout`) |
| `/checkout` | customer | Card checkout — spinner, then an iframe-embedded card widget |
| `/orders` | customer | Own order history (each order links to its invoice) |
| `/invoice/:orderId` | customer | Standalone, chrome-less printable invoice — opens in a new tab |
| `/diagnostics` | anyone | On-demand uncaught error / console error, for testing error capture |
| `/embed/card-widget` | (iframe only) | The card-details widget embedded on `/checkout` |
| `/admin/inventory` | employee, admin | Edit stock, upload a product image |
| `/admin/orders` | employee, admin | Manage all orders |
| `/admin/dashboard` | admin | Sales figures |
| `/admin/customers` | admin | Customer list |

## Data and state

`src/data/seed.ts` is the starting "database" (3 users, 8 products, 2 orders). `src/store/useAppStore.ts`
is a single Zustand store holding the live copy, persisted to `localStorage` under the key
`northwind-goods-store` — refreshing the page keeps your state; clearing that key (or your
browser storage) resets the app back to the seed data. That's exactly what NL-WebT's
`resetBrowserState` tool does between test runs, so generated tests can assume a clean seed
state.

## Notes for testing

Every interactive element (inputs, buttons, links, table rows) has a stable `data-testid`, e.g.
`product-add-prod-coffee-set`, `admin-order-mark-shipped-order-1002`, `nav-cart` — prefer those
over text/CSS selectors when writing or reviewing generated tests.

### Browser-capability coverage

This app was extended specifically to exercise the browser tools beyond basic click/type — each
of these maps to a real NL-WebT tool (`agents/tests-author.md`'s "Additional browser
capabilities"):

- **Native confirm() dialogs**: removing a cart item (`cart-remove-<productId>`) and cancelling an
  order (`admin-order-cancel-<orderId>`) both gate on `window.confirm`, dismissed by default —
  exactly the case `set_dialog_handler`/`getDialogs` exist for.
- **Uncaught errors and console errors**: `/diagnostics` — `diagnostics-trigger-error` throws
  synchronously (an uncaught `pageerror`); `diagnostics-console-error` logs a fixed
  `console.error` message and increments `diagnostics-console-error-count`. Both messages are
  exported constants (`DIAGNOSTICS_ERROR_MESSAGE`, `DIAGNOSTICS_CONSOLE_ERROR_MESSAGE`) so a test
  can assert on them exactly.
- **A popup / new tab**: each order row's `order-invoice-link-<orderId>` (`target="_blank"`) opens
  `/invoice/:orderId` in a genuinely new tab — a chrome-less page with its own `document.title`.
- **An iframe with an input inside**: `/checkout`'s `checkout-card-iframe` embeds
  `/embed/card-widget`, whose `embed-card-number-input`/`embed-card-submit` live inside the frame
  and can only be reached with `iframe: "[data-testid=checkout-card-iframe]"` (or an equivalent
  selector) — the parent page only learns the result via `postMessage`, surfaced as
  `checkout-card-confirmed`.
- **A file upload**: `/admin/inventory`'s `inventory-image-input` (`<input type="file">`) accepts
  an image, `.txt`, or `.csv`, previewed client-side via `inventory-upload-summary`.
- **A mobile-only hamburger menu**: `NavBar`'s `.nav-desktop-links`/`.nav-mobile-toggle` are pure
  CSS media queries (break at 767/768px) — actually resize the viewport with `set_viewport` to see
  `nav-mobile-menu-button` and `nav-mobile-drawer`; nothing here reads the viewport in JS.
- **An async loading state**: `/checkout` shows `checkout-payment-loading` (a spinner) for a fixed
  ~600ms before the payment iframe replaces it — wait for the real signal (the iframe appearing),
  never a fixed sleep.

## `generated_sample/`

Example output from actually running NL-WebT's tests-author agent against this app, once with
the Claude runner and once with the Ollama runner — see `generated_sample/README.md`.
