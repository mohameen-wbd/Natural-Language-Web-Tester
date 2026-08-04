import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Box, Button, Callout, Flex, Heading, Table, Text, TextField } from "@radix-ui/themes";
import { useAppStore } from "../store/useAppStore";
import { formatCurrency } from "../lib/format";

export function CartPage() {
  const cart = useAppStore((s) => s.cart);
  const products = useAppStore((s) => s.products);
  const setCartQuantity = useAppStore((s) => s.setCartQuantity);
  const removeFromCart = useAppStore((s) => s.removeFromCart);
  const checkout = useAppStore((s) => s.checkout);
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  const lines = cart
    .map((item) => {
      const product = products.find((p) => p.id === item.productId);
      return product ? { product, quantity: item.quantity } : null;
    })
    .filter((l): l is { product: (typeof products)[number]; quantity: number } => l !== null);

  const total = lines.reduce((sum, l) => sum + l.product.price * l.quantity, 0);

  // Uses the browser's real confirm() dialog, not an in-page modal — the item
  // is only dropped if the dialog is accepted.
  function handleRemove(productId: string, productName: string) {
    if (!window.confirm(`Remove "${productName}" from your cart?`)) return;
    removeFromCart(productId);
    setError(null);
  }

  function handleCheckout() {
    const result = checkout();
    if (!result.ok) {
      setError(result.error);
      return;
    }
    navigate("/orders", { state: { justPlacedOrderId: result.orderId } });
  }

  if (lines.length === 0) {
    return (
      <Box p="5">
        <Heading size="6" mb="3">
          Your cart
        </Heading>
        <Text data-testid="cart-empty">
          Your cart is empty. <Link to="/">Browse the shop</Link>.
        </Text>
      </Box>
    );
  }

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Your cart
      </Heading>

      <Table.Root data-testid="cart-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Product</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Price</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Quantity</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Subtotal</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell></Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {lines.map(({ product, quantity }) => (
            <Table.Row key={product.id} data-testid={`cart-item-${product.id}`}>
              <Table.Cell>{product.name}</Table.Cell>
              <Table.Cell>{formatCurrency(product.price)}</Table.Cell>
              <Table.Cell>
                <TextField.Root
                  type="number"
                  min={1}
                  max={product.stock}
                  value={quantity}
                  data-testid={`cart-qty-${product.id}`}
                  style={{ width: 72 }}
                  onChange={(e) => {
                    const result = setCartQuantity(product.id, Math.max(0, Number(e.target.value) || 0));
                    setError(result.ok ? null : result.error);
                  }}
                />
              </Table.Cell>
              <Table.Cell>{formatCurrency(product.price * quantity)}</Table.Cell>
              <Table.Cell>
                <Button
                  size="1"
                  variant="soft"
                  color="red"
                  data-testid={`cart-remove-${product.id}`}
                  onClick={() => handleRemove(product.id, product.name)}
                >
                  Remove
                </Button>
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>

      <Flex justify="between" align="center" mt="4">
        <Heading size="4">Total: {formatCurrency(total)}</Heading>
        <Flex align="center" gap="3">
          <Button size="3" variant="soft" asChild>
            <Link to="/checkout" data-testid="cart-pay-by-card">
              Pay by card
            </Link>
          </Button>
          <Button size="3" data-testid="cart-checkout" onClick={handleCheckout}>
            Checkout
          </Button>
        </Flex>
      </Flex>

      {error && (
        <Callout.Root color="red" mt="3" data-testid="cart-error">
          <Callout.Text>{error}</Callout.Text>
        </Callout.Root>
      )}
    </Box>
  );
}
