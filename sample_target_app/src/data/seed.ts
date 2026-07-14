import type { Order, Product, User } from "../types";

// Fixed, hardcoded starting data — this app has no backend, so this
// literally is the database. The zustand store (see src/store/useAppStore.ts)
// copies this into localStorage on first load and mutates it from there;
// resetting browser state (or clearing localStorage) brings it back to
// exactly this.

export const SEED_USERS: User[] = [
  { id: "user-admin", name: "Ava Admin", email: "admin@northwind.test", password: "admin123", role: "admin" },
  { id: "user-employee", name: "Evan Employee", email: "employee@northwind.test", password: "employee123", role: "employee" },
  { id: "user-customer", name: "Casey Customer", email: "customer@northwind.test", password: "customer123", role: "customer" },
];

export const SEED_PRODUCTS: Product[] = [
  {
    id: "prod-coffee-set",
    name: "Ceramic Pour-Over Coffee Set",
    category: "Kitchen",
    price: 34,
    stock: 18,
    description: "A hand-glazed ceramic dripper with a matching 500ml carafe.",
  },
  {
    id: "prod-standing-desk",
    name: "Standing Desk Converter",
    category: "Office",
    price: 129,
    stock: 6,
    description: "Sit-to-stand tabletop riser with a spring-assisted lift.",
  },
  {
    id: "prod-water-bottle",
    name: "Insulated Steel Water Bottle",
    category: "Outdoors",
    price: 22,
    stock: 40,
    description: "Double-walled 750ml bottle that keeps drinks cold for 24 hours.",
  },
  {
    id: "prod-keyboard",
    name: "Wireless Mechanical Keyboard",
    category: "Electronics",
    price: 89,
    stock: 12,
    description: "Hot-swappable switches with a USB-C rechargeable battery.",
  },
  {
    id: "prod-skillet",
    name: "Cast Iron Skillet, 10 inch",
    category: "Kitchen",
    price: 45,
    stock: 25,
    description: "Pre-seasoned cast iron, oven-safe to 500°F.",
  },
  {
    id: "prod-office-chair",
    name: "Ergonomic Mesh Office Chair",
    category: "Office",
    price: 215,
    stock: 4,
    description: "Breathable mesh back with adjustable lumbar support and armrests.",
  },
  {
    id: "prod-rain-jacket",
    name: "Packable Rain Jacket",
    category: "Outdoors",
    price: 68,
    stock: 15,
    description: "Waterproof shell that folds into its own chest pocket.",
  },
  {
    id: "prod-dock",
    name: "USB-C Docking Station",
    category: "Electronics",
    price: 59,
    stock: 0,
    description: "9-in-1 hub with HDMI, ethernet, and 100W passthrough charging.",
  },
];

// Two orders already on Casey Customer's account, so "My Orders" and the
// admin Sales/Orders views aren't empty on a fresh load.
export const SEED_ORDERS: Order[] = [
  {
    id: "order-1001",
    customerId: "user-customer",
    customerName: "Casey Customer",
    items: [{ productId: "prod-water-bottle", name: "Insulated Steel Water Bottle", unitPrice: 22, quantity: 2 }],
    total: 44,
    status: "delivered",
    placedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: "order-1002",
    customerId: "user-customer",
    customerName: "Casey Customer",
    items: [{ productId: "prod-keyboard", name: "Wireless Mechanical Keyboard", unitPrice: 89, quantity: 1 }],
    total: 89,
    status: "shipped",
    placedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
  },
];
