import { useState } from "react";
import { Badge, Box, Button, Callout, Heading, Table, TextField } from "@radix-ui/themes";
import { useAppStore } from "../../store/useAppStore";
import { formatCurrency } from "../../lib/format";

export function InventoryPage() {
  const products = useAppStore((s) => s.products);
  const updateProductStock = useAppStore((s) => s.updateProductStock);
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedId, setSavedId] = useState<string | null>(null);

  function draftFor(productId: string, actual: number): number {
    return drafts[productId] ?? actual;
  }

  function handleSave(productId: string) {
    const result = updateProductStock(productId, draftFor(productId, 0));
    if (!result.ok) {
      setErrors((e) => ({ ...e, [productId]: result.error }));
      return;
    }
    setErrors((e) => {
      const next = { ...e };
      delete next[productId];
      return next;
    });
    setSavedId(productId);
    setTimeout(() => setSavedId((id) => (id === productId ? null : id)), 1500);
  }

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Inventory
      </Heading>
      <Table.Root data-testid="inventory-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Product</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Price</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Stock</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell></Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {products.map((product) => (
            <Table.Row key={product.id} data-testid={`inventory-row-${product.id}`}>
              <Table.Cell>{product.name}</Table.Cell>
              <Table.Cell>{product.category}</Table.Cell>
              <Table.Cell>{formatCurrency(product.price)}</Table.Cell>
              <Table.Cell>
                <TextField.Root
                  type="number"
                  min={0}
                  value={draftFor(product.id, product.stock)}
                  data-testid={`inventory-stock-input-${product.id}`}
                  style={{ width: 88 }}
                  onChange={(e) => setDrafts((d) => ({ ...d, [product.id]: Number(e.target.value) }))}
                />
                {product.stock === 0 && (
                  <Badge color="red" ml="2">
                    Out of stock
                  </Badge>
                )}
              </Table.Cell>
              <Table.Cell>
                <Button size="1" data-testid={`inventory-save-${product.id}`} onClick={() => handleSave(product.id)}>
                  {savedId === product.id ? "Saved" : "Save"}
                </Button>
                {errors[product.id] && (
                  <Callout.Root color="red" size="1" mt="2" data-testid={`inventory-error-${product.id}`}>
                    <Callout.Text>{errors[product.id]}</Callout.Text>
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
