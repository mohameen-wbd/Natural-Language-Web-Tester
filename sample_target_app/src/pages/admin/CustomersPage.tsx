import { useMemo } from "react";
import { Box, Heading, Table } from "@radix-ui/themes";
import { useAppStore } from "../../store/useAppStore";
import { formatCurrency } from "../../lib/format";

export function CustomersPage() {
  const users = useAppStore((s) => s.users);
  const orders = useAppStore((s) => s.orders);

  const customers = useMemo(() => {
    return users
      .filter((u) => u.role === "customer")
      .map((customer) => {
        const customerOrders = orders.filter((o) => o.customerId === customer.id && o.status !== "cancelled");
        const totalSpent = customerOrders.reduce((sum, o) => sum + o.total, 0);
        return { ...customer, orderCount: customerOrders.length, totalSpent };
      });
  }, [users, orders]);

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Customers
      </Heading>
      <Table.Root data-testid="customers-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Email</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Orders</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Total spent</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {customers.map((customer) => (
            <Table.Row key={customer.id} data-testid={`customer-row-${customer.id}`}>
              <Table.Cell>{customer.name}</Table.Cell>
              <Table.Cell>{customer.email}</Table.Cell>
              <Table.Cell>{customer.orderCount}</Table.Cell>
              <Table.Cell>{formatCurrency(customer.totalSpent)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Box>
  );
}
