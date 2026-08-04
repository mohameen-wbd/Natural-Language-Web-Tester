import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Box, Button, Callout, Card, Flex, Heading, Spinner, Table, Text } from "@radix-ui/themes";
import { useAppStore } from "../store/useAppStore";
import { formatCurrency } from "../lib/format";
import { CARD_WIDGET_MESSAGE_SOURCE, type CardValidatedMessage } from "./embed/CardWidgetPage";

// How long the fake "connecting to the payment provider" step takes. Fixed and
// short on purpose: long enough that a test has to wait for a real signal
// (the spinner disappearing / the iframe appearing), short enough to be quick.
const PAYMENT_PROVIDER_DELAY_MS = 600;

export function CheckoutPage() {
  const cart = useAppStore((s) => s.cart);
  const products = useAppStore((s) => s.products);
  const checkout = useAppStore((s) => s.checkout);
  const navigate = useNavigate();

  const [paymentReady, setPaymentReady] = useState(false);
  const [cardLast4, setCardLast4] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setPaymentReady(true), PAYMENT_PROVIDER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  // The card number is typed inside the iframe; the only thing that crosses
  // back into this page is a postMessage with the last 4 digits.
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const data = event.data as CardValidatedMessage | undefined;
      if (data?.source !== CARD_WIDGET_MESSAGE_SOURCE || data.type !== "card-validated") return;
      setCardLast4(data.last4);
      setError(null);
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const lines = cart
    .map((item) => {
      const product = products.find((p) => p.id === item.productId);
      return product ? { product, quantity: item.quantity } : null;
    })
    .filter((l): l is { product: (typeof products)[number]; quantity: number } => l !== null);

  const total = lines.reduce((sum, l) => sum + l.product.price * l.quantity, 0);

  function handlePlaceOrder() {
    if (!cardLast4) {
      setError("Save your card details in the payment frame first.");
      return;
    }
    const result = checkout(cardLast4);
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
          Card checkout
        </Heading>
        <Text data-testid="checkout-empty">
          There's nothing to pay for — your cart is empty. <Link to="/">Browse the shop</Link>.
        </Text>
      </Box>
    );
  }

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Card checkout
      </Heading>

      <Flex direction="column" gap="4" style={{ maxWidth: 720 }}>
        <Table.Root data-testid="checkout-summary-table">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Product</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Quantity</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Subtotal</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {lines.map(({ product, quantity }) => (
              <Table.Row key={product.id} data-testid={`checkout-line-${product.id}`}>
                <Table.Cell>{product.name}</Table.Cell>
                <Table.Cell>{quantity}</Table.Cell>
                <Table.Cell>{formatCurrency(product.price * quantity)}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>

        <Heading size="4" data-testid="checkout-total">
          Total: {formatCurrency(total)}
        </Heading>

        <Card>
          <Heading size="3" mb="2">
            Payment
          </Heading>
          {paymentReady ? (
            <iframe
              src="/embed/card-widget"
              title="Northwind Pay card details"
              data-testid="checkout-card-iframe"
              style={{ width: "100%", height: 300, border: "1px solid var(--gray-5)", borderRadius: 6 }}
            />
          ) : (
            <Flex align="center" gap="2" data-testid="checkout-payment-loading">
              <Spinner />
              <Text size="2" color="gray">
                Connecting to Northwind Pay…
              </Text>
            </Flex>
          )}
        </Card>

        <Flex align="center" gap="3">
          <Button
            size="3"
            disabled={!cardLast4}
            data-testid="checkout-place-order"
            onClick={handlePlaceOrder}
          >
            Place order
          </Button>
          {cardLast4 ? (
            <Badge color="green" data-testid="checkout-card-confirmed">
              Card ending {cardLast4} ready
            </Badge>
          ) : (
            <Text size="2" color="gray" data-testid="checkout-card-required-note">
              Save a card in the payment frame to enable this button.
            </Text>
          )}
        </Flex>

        {error && (
          <Callout.Root color="red" data-testid="checkout-error">
            <Callout.Text>{error}</Callout.Text>
          </Callout.Root>
        )}
      </Flex>
    </Box>
  );
}
