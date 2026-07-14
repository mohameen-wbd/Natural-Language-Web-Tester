import { useMemo } from "react";
import { Box, Grid, Heading, Table } from "@radix-ui/themes";
import { useAppStore } from "../../store/useAppStore";
import { formatCurrency } from "../../lib/format";
import { StatCard } from "../../components/StatCard";

// Every figure here is derived live from `orders` — nothing is a hardcoded
// display number, so placing a new order (or cancelling one) immediately
// changes what this page shows.
export function DashboardPage() {
  const orders = useAppStore((s) => s.orders);

  const summary = useMemo(() => {
    const counted = orders.filter((o) => o.status !== "cancelled");
    const totalRevenue = counted.reduce((sum, o) => sum + o.total, 0);
    const orderCount = counted.length;
    const averageOrder = orderCount > 0 ? totalRevenue / orderCount : 0;

    const revenueByProduct = new Map<string, { name: string; revenue: number; unitsSold: number }>();
    for (const order of counted) {
      for (const item of order.items) {
        const entry = revenueByProduct.get(item.productId) ?? { name: item.name, revenue: 0, unitsSold: 0 };
        entry.revenue += item.unitPrice * item.quantity;
        entry.unitsSold += item.quantity;
        revenueByProduct.set(item.productId, entry);
      }
    }
    const topProducts = [...revenueByProduct.entries()]
      .sort((a, b) => b[1].revenue - a[1].revenue)
      .slice(0, 5);

    return { totalRevenue, orderCount, averageOrder, topProducts };
  }, [orders]);

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Sales dashboard
      </Heading>

      <Grid columns={{ initial: "1", sm: "3" }} gap="4" mb="5">
        <StatCard testId="stat-total-revenue" label="Total revenue" value={formatCurrency(summary.totalRevenue)} />
        <StatCard testId="stat-order-count" label="Orders (excl. cancelled)" value={String(summary.orderCount)} />
        <StatCard testId="stat-average-order" label="Average order value" value={formatCurrency(summary.averageOrder)} />
      </Grid>

      <Heading size="4" mb="3">
        Top products by revenue
      </Heading>
      <Table.Root data-testid="top-products-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Product</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Units sold</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Revenue</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {summary.topProducts.map(([productId, entry]) => (
            <Table.Row key={productId} data-testid={`top-product-row-${productId}`}>
              <Table.Cell>{entry.name}</Table.Cell>
              <Table.Cell>{entry.unitsSold}</Table.Cell>
              <Table.Cell>{formatCurrency(entry.revenue)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Box>
  );
}
