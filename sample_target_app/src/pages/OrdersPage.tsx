import { useLocation } from "react-router-dom";
import { Badge, Box, Callout, Card, Flex, Heading, Text } from "@radix-ui/themes";
import { useAppStore, useCurrentUser } from "../store/useAppStore";
import { formatCurrency, formatDate } from "../lib/format";
import type { OrderStatus } from "../types";

const STATUS_COLOR: Record<OrderStatus, "orange" | "blue" | "green" | "red"> = {
  pending: "orange",
  shipped: "blue",
  delivered: "green",
  cancelled: "red",
};

export function OrdersPage() {
  const user = useCurrentUser();
  // Select the raw array (a stable reference) and filter it in render,
  // rather than filtering inside the selector itself — a selector that
  // returns a fresh array every call trips useSyncExternalStore's
  // "getSnapshot should be cached" loop guard.
  const allOrders = useAppStore((s) => s.orders);
  const orders = allOrders.filter((o) => o.customerId === user?.id);
  const location = useLocation();
  const justPlacedOrderId = (location.state as { justPlacedOrderId?: string } | null)?.justPlacedOrderId;

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        My orders
      </Heading>

      {justPlacedOrderId && (
        <Callout.Root color="green" mb="4" data-testid="order-success-banner">
          <Callout.Text>Order {justPlacedOrderId} placed successfully.</Callout.Text>
        </Callout.Root>
      )}

      {orders.length === 0 ? (
        <Text data-testid="orders-empty">You haven't placed any orders yet.</Text>
      ) : (
        <Flex direction="column" gap="3">
          {orders.map((order) => (
            <Card key={order.id} data-testid={`order-row-${order.id}`}>
              <Flex justify="between" align="start">
                <Flex direction="column" gap="1">
                  <Text weight="medium">{order.id}</Text>
                  <Text size="2" color="gray">
                    Placed {formatDate(order.placedAt)}
                  </Text>
                  <Text size="2">
                    {order.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}
                  </Text>
                  {/* Genuinely opens a second tab — /invoice/:orderId is a
                      standalone page with no nav bar. */}
                  <a
                    href={`/invoice/${order.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`order-invoice-link-${order.id}`}
                  >
                    View printable invoice
                  </a>
                </Flex>
                <Flex direction="column" align="end" gap="1">
                  <Badge color={STATUS_COLOR[order.status]} data-testid={`order-status-${order.id}`}>
                    {order.status}
                  </Badge>
                  <Text weight="bold">{formatCurrency(order.total)}</Text>
                </Flex>
              </Flex>
            </Card>
          ))}
        </Flex>
      )}
    </Box>
  );
}
