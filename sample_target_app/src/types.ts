export type Role = "customer" | "employee" | "admin";

export interface User {
  id: string;
  name: string;
  email: string;
  // Plaintext on purpose: this is a static demo with no backend, not a
  // real auth system. Never do this in a real application.
  password: string;
  role: Role;
}

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  stock: number;
  description: string;
}

export type OrderStatus = "pending" | "shipped" | "delivered" | "cancelled";

// Legal next statuses for each order status — enforced by updateOrderStatus
// in the store, not just suggested in the UI, so an order can't skip states
// (e.g. jump straight to "delivered") or move backward once shipped.
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

export interface OrderItem {
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export interface Order {
  id: string;
  customerId: string;
  customerName: string;
  items: OrderItem[];
  total: number;
  status: OrderStatus;
  placedAt: string;
  // Only ever set when an order is cancelled — it's whatever the employee
  // typed into the native window.prompt() on the manage-orders page.
  cancellationReason?: string;
  // Last 4 digits of the card, when the order was paid for through the
  // embedded card widget on /checkout rather than the plain cart checkout.
  paidWithCardLast4?: string;
}

export interface CartItem {
  productId: string;
  quantity: number;
}
