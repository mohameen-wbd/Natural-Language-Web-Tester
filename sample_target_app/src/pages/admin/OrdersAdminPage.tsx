import { useState } from "react";
import { Badge, Box, Button, Callout, Flex, Heading, Table, Text } from "@radix-ui/themes";
import { useAppStore } from "../../store/useAppStore";
import { formatCurrency, formatDate } from "../../lib/format";
import type { Order, OrderStatus } from "../../types";

const STATUS_COLOR: Record<OrderStatus, "orange" | "blue" | "green" | "red"> = {
  pending: "orange",
  shipped: "blue",
  delivered: "green",
  cancelled: "red",
};

export function OrdersAdminPage() {
  const orders = useAppStore((s) => s.orders);
  const updateOrderStatus = useAppStore((s) => s.updateOrderStatus);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function handleTransition(orderId: string, status: OrderStatus, reason?: string) {
    const result = updateOrderStatus(orderId, status, reason);
    setErrors((e) => {
      const next = { ...e };
      if (result.ok) delete next[orderId];
      else next[orderId] = result.error;
      return next;
    });
    return result;
  }

  // Cancelling is the one destructive action here, so it goes through the
  // browser's own dialogs rather than an in-page modal:
  //   confirm() -> proceed or not
  //   prompt()  -> optional reason (dismissing it just means "no reason")
  //   alert()   -> confirmation once it's actually cancelled
  function handleCancel(order: Order) {
    if (!window.confirm(`Cancel ${order.id} for ${order.customerName}? This cannot be undone.`)) return;
    const reason = window.prompt("Reason for cancelling this order (optional):", "Customer request");
    const result = handleTransition(order.id, "cancelled", reason ?? undefined);
    if (result.ok) window.alert(`Order ${order.id} has been cancelled.`);
  }

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        All orders
      </Heading>
      <Table.Root data-testid="admin-orders-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Order</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Customer</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Placed</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Total</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell></Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {orders.map((order) => (
            <Table.Row key={order.id} data-testid={`admin-order-row-${order.id}`}>
              <Table.Cell>{order.id}</Table.Cell>
              <Table.Cell>{order.customerName}</Table.Cell>
              <Table.Cell>{formatDate(order.placedAt)}</Table.Cell>
              <Table.Cell>{formatCurrency(order.total)}</Table.Cell>
              <Table.Cell>
                <Badge color={STATUS_COLOR[order.status]}>{order.status}</Badge>
                {order.cancellationReason && (
                  <Text as="p" size="1" color="gray" data-testid={`admin-order-cancel-reason-${order.id}`}>
                    Reason: {order.cancellationReason}
                  </Text>
                )}
              </Table.Cell>
              <Table.Cell>
                <Flex gap="2">
                  {order.status === "pending" && (
                    <>
                      <Button
                        size="1"
                        data-testid={`admin-order-mark-shipped-${order.id}`}
                        onClick={() => handleTransition(order.id, "shipped")}
                      >
                        Mark shipped
                      </Button>
                      <Button
                        size="1"
                        variant="soft"
                        color="red"
                        data-testid={`admin-order-cancel-${order.id}`}
                        onClick={() => handleCancel(order)}
                      >
                        Cancel
                      </Button>
                    </>
                  )}
                  {order.status === "shipped" && (
                    <Button
                      size="1"
                      data-testid={`admin-order-mark-delivered-${order.id}`}
                      onClick={() => handleTransition(order.id, "delivered")}
                    >
                      Mark delivered
                    </Button>
                  )}
                </Flex>
                {errors[order.id] && (
                  <Callout.Root color="red" size="1" mt="2" data-testid={`admin-order-error-${order.id}`}>
                    <Callout.Text>{errors[order.id]}</Callout.Text>
                  </Callout.Root>
                )}
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Box>
  );
}
