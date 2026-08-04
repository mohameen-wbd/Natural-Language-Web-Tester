import { create } from "zustand";
import { persist } from "zustand/middleware";
import { SEED_ORDERS, SEED_PRODUCTS, SEED_USERS } from "../data/seed";
import {
  ORDER_STATUS_TRANSITIONS,
  type CartItem,
  type Order,
  type OrderStatus,
  type Product,
  type Role,
  type User,
} from "../types";

interface AppState {
  users: User[];
  products: Product[];
  orders: Order[];
  currentUserId: string | null;
  cart: CartItem[];

  login: (email: string, password: string) => { ok: true } | { ok: false; error: string };
  signup: (name: string, email: string, password: string) => { ok: true } | { ok: false; error: string };
  logout: () => void;

  addToCart: (productId: string, quantity: number) => { ok: true } | { ok: false; error: string };
  setCartQuantity: (productId: string, quantity: number) => { ok: true } | { ok: false; error: string };
  removeFromCart: (productId: string) => void;
  // `cardLast4` is only passed by the /checkout page, which collects the card
  // number inside the embedded widget iframe.
  checkout: (cardLast4?: string) => { ok: true; orderId: string } | { ok: false; error: string };

  updateOrderStatus: (
    orderId: string,
    status: OrderStatus,
    reason?: string
  ) => { ok: true } | { ok: false; error: string };
  updateProductStock: (productId: string, stock: number) => { ok: true } | { ok: false; error: string };
}

function currentUserOf(state: AppState): User | undefined {
  return state.users.find((u) => u.id === state.currentUserId);
}

// How much of a product is already claimed by the cart — addToCart and
// setCartQuantity both check against (stock - reserved by everything else
// in the cart), not just raw stock, so the cart can never represent more
// than what's actually available.
function cartQuantityOf(cart: CartItem[], productId: string): number {
  return cart.find((c) => c.productId === productId)?.quantity ?? 0;
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      users: SEED_USERS,
      products: SEED_PRODUCTS,
      orders: SEED_ORDERS,
      currentUserId: null,
      cart: [],

      login: (email, password) => {
        const user = get().users.find(
          (u) => u.email.toLowerCase() === email.trim().toLowerCase() && u.password === password
        );
        if (!user) return { ok: false, error: "Incorrect email or password." };
        set({ currentUserId: user.id });
        return { ok: true };
      },

      signup: (name, email, password) => {
        const trimmedEmail = email.trim().toLowerCase();
        if (!name.trim()) return { ok: false, error: "Name is required." };
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
          return { ok: false, error: "Enter a valid email address." };
        }
        if (password.length < 6) return { ok: false, error: "Password must be at least 6 characters." };
        if (get().users.some((u) => u.email.toLowerCase() === trimmedEmail)) {
          return { ok: false, error: "An account with that email already exists." };
        }
        const user: User = {
          id: `user-${Date.now()}`,
          name: name.trim(),
          email: trimmedEmail,
          password,
          role: "customer",
        };
        set((state) => ({ users: [...state.users, user], currentUserId: user.id }));
        return { ok: true };
      },

      logout: () => set({ currentUserId: null, cart: [] }),

      addToCart: (productId, quantity) => {
        const state = get();
        const product = state.products.find((p) => p.id === productId);
        if (!product) return { ok: false, error: "That product no longer exists." };
        const alreadyInCart = cartQuantityOf(state.cart, productId);
        if (alreadyInCart + quantity > product.stock) {
          return { ok: false, error: `Only ${product.stock - alreadyInCart} more in stock.` };
        }
        set((s) => {
          const existing = s.cart.find((c) => c.productId === productId);
          const cart = existing
            ? s.cart.map((c) => (c.productId === productId ? { ...c, quantity: c.quantity + quantity } : c))
            : [...s.cart, { productId, quantity }];
          return { cart };
        });
        return { ok: true };
      },

      setCartQuantity: (productId, quantity) => {
        if (quantity <= 0) {
          get().removeFromCart(productId);
          return { ok: true };
        }
        const product = get().products.find((p) => p.id === productId);
        if (!product) return { ok: false, error: "That product no longer exists." };
        if (quantity > product.stock) {
          return { ok: false, error: `Only ${product.stock} in stock.` };
        }
        set((s) => ({ cart: s.cart.map((c) => (c.productId === productId ? { ...c, quantity } : c)) }));
        return { ok: true };
      },

      removeFromCart: (productId) => set((s) => ({ cart: s.cart.filter((c) => c.productId !== productId) })),

      checkout: (cardLast4) => {
        const state = get();
        const user = currentUserOf(state);
        if (!user) return { ok: false, error: "You must be logged in to check out." };
        if (user.role !== "customer") return { ok: false, error: "Only customer accounts can place orders." };
        if (state.cart.length === 0) return { ok: false, error: "Your cart is empty." };

        // Re-validate stock at checkout, not just at add-to-cart time — an
        // employee could have adjusted inventory in the meantime.
        for (const item of state.cart) {
          const product = state.products.find((p) => p.id === item.productId);
          if (!product || item.quantity > product.stock) {
            return {
              ok: false,
              error: `"${product?.name ?? item.productId}" no longer has enough stock — update your cart and try again.`,
            };
          }
        }

        const items = state.cart.map((item) => {
          const product = state.products.find((p) => p.id === item.productId)!;
          return { productId: product.id, name: product.name, unitPrice: product.price, quantity: item.quantity };
        });
        const total = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
        const order: Order = {
          id: `order-${Date.now()}`,
          customerId: user.id,
          customerName: user.name,
          items,
          total,
          status: "pending",
          placedAt: new Date().toISOString(),
          ...(cardLast4 ? { paidWithCardLast4: cardLast4 } : {}),
        };

        set((s) => ({
          orders: [order, ...s.orders],
          products: s.products.map((p) => {
            const inOrder = items.find((i) => i.productId === p.id);
            return inOrder ? { ...p, stock: p.stock - inOrder.quantity } : p;
          }),
          cart: [],
        }));
        return { ok: true, orderId: order.id };
      },

      updateOrderStatus: (orderId, status, reason) => {
        const order = get().orders.find((o) => o.id === orderId);
        if (!order) return { ok: false, error: "Order not found." };
        if (!ORDER_STATUS_TRANSITIONS[order.status].includes(status)) {
          return { ok: false, error: `Cannot move an order from "${order.status}" to "${status}".` };
        }
        const trimmedReason = reason?.trim();
        set((s) => ({
          orders: s.orders.map((o) =>
            o.id === orderId
              ? { ...o, status, ...(trimmedReason ? { cancellationReason: trimmedReason } : {}) }
              : o
          ),
        }));
        return { ok: true };
      },

      updateProductStock: (productId, stock) => {
        if (!Number.isInteger(stock) || stock < 0) {
          return { ok: false, error: "Stock must be a whole number of 0 or more." };
        }
        set((s) => ({ products: s.products.map((p) => (p.id === productId ? { ...p, stock } : p)) }));
        return { ok: true };
      },
    }),
    { name: "northwind-goods-store" }
  )
);

export function useCurrentUser(): User | undefined {
  return useAppStore((s) => s.users.find((u) => u.id === s.currentUserId));
}

export function hasRole(user: User | undefined, ...roles: Role[]): boolean {
  return !!user && roles.includes(user.role);
}
