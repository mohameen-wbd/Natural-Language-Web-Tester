import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { Badge, Box, Flex, Heading, Separator, Table, Text } from "@radix-ui/themes";
import { useAppStore } from "../store/useAppStore";
import { formatCurrency, formatDate } from "../lib/format";

// A standalone, chrome-less page (no nav bar) meant to be opened in a new tab
// from an order via target="_blank". It reads the order straight out of the
// persisted store, so a new tab shows the same data as the tab that opened it.
export function InvoicePage() {
  const { orderId } = useParams<{ orderId: string }>();
  const order = useAppStore((s) => s.orders.find((o) => o.id === orderId));

  // The tab title is part of the assertable outcome: a test that opened a new
  // tab can check it landed on the right invoice.
  useEffect(() => {
    document.title = order ? `Invoice ${order.id} · Northwind Goods` : "Invoice not found · Northwind Goods";
    return () => {
      document.title = "Northwind Goods";
    };
  }, [order]);

  if (!order) {
    return (
      <Box p="5" data-testid="invoice-page">
        <Heading size="5" mb="2">
          Invoice not found
        </Heading>
        <Text data-testid="invoice-not-found">No order matches the id "{orderId}".</Text>
      </Box>
    );
  }

  return (
    <Box p="6" data-testid="invoice-page" style={{ maxWidth: 720 }}>
      <Flex justify="between" align="start">
        <Box>
          <Heading size="6">Northwind Goods</Heading>
          <Text size="2" color="gray">
            123 Harbour Road, Portland
          </Text>
        </Box>
        <Box>
          <Heading size="4" data-testid="invoice-order-id">
            Invoice {order.id}
          </Heading>
          <Text size="2" color="gray" data-testid="invoice-placed-at">
            Placed {formatDate(order.placedAt)}
          </Text>
        </Box>
      </Flex>

      <Separator size="4" my="4" />

      <Flex justify="between" align="center" mb="4">
        <Text data-testid="invoice-customer-name">Billed to: {order.customerName}</Text>
        <Badge data-testid="invoice-status">{order.status}</Badge>
      </Flex>

      <Table.Root data-testid="invoice-items-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Item</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Qty</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Unit price</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Line total</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {order.items.map((item) => (
            <Table.Row key={item.productId} data-testid={`invoice-item-row-${item.productId}`}>
              <Table.Cell>{item.name}</Table.Cell>
              <Table.Cell>{item.quantity}</Table.Cell>
              <Table.Cell>{formatCurrency(item.unitPrice)}</Table.Cell>
              <Table.Cell>{formatCurrency(item.unitPrice * item.quantity)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>

      <Flex justify="end" mt="4">
        <Heading size="4" data-testid="invoice-total">
          Total: {formatCurrency(order.total)}
        </Heading>
      </Flex>

      {order.paidWithCardLast4 && (
        <Text size="2" color="gray" data-testid="invoice-paid-with-card">
          Paid by card ending {order.paidWithCardLast4}
        </Text>
      )}

      {order.cancellationReason && (
        <Text size="2" color="red" data-testid="invoice-cancellation-reason">
          Cancelled: {order.cancellationReason}
        </Text>
      )}
    </Box>
  );
}
