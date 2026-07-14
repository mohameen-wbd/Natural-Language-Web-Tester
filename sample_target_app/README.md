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

## Routes

| Path | Who | Page |
|---|---|---|
| `/` | anyone | Storefront (browse + add to cart) |
| `/login`, `/signup` | anyone | Auth |
| `/cart` | customer | Cart + checkout |
| `/orders` | customer | Own order history |
| `/admin/inventory` | employee, admin | Edit stock |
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

## `generated_sample/`

Example output from actually running NL-WebT's tests-author agent against this app, once with
the Claude runner and once with the Ollama runner — see `generated_sample/README.md`.
