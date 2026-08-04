import { useState } from "react";
import { Badge, Box, Button, Callout, Flex, Heading, Text, TextField } from "@radix-ui/themes";

// Stands in for a third-party payment widget: a chrome-less page of this same
// app, loaded inside an <iframe> on /checkout. It's same-origin, so a test can
// reach into the frame, but the parent page still only learns about the card
// through a postMessage — exactly like a real hosted card field.
export const CARD_WIDGET_MESSAGE_SOURCE = "northwind-card-widget";

export interface CardValidatedMessage {
  source: typeof CARD_WIDGET_MESSAGE_SOURCE;
  type: "card-validated";
  last4: string;
}

export function CardWidgetPage() {
  const [cardNumber, setCardNumber] = useState("");
  const [accepted, setAccepted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function handleSubmit() {
    const digits = cardNumber.replace(/[\s-]/g, "");
    if (!/^\d{16}$/.test(digits)) {
      setAccepted(null);
      setError("Enter a 16-digit card number.");
      return;
    }
    const last4 = digits.slice(-4);
    setError(null);
    setAccepted(last4);
    if (window.parent !== window) {
      const message: CardValidatedMessage = { source: CARD_WIDGET_MESSAGE_SOURCE, type: "card-validated", last4 };
      window.parent.postMessage(message, window.location.origin);
    }
  }

  return (
    <Box p="4" data-testid="embed-card-widget">
      <Flex direction="column" gap="3">
        <Flex justify="between" align="center">
          <Heading size="3">Card details</Heading>
          <Badge color="gray">Northwind Pay</Badge>
        </Flex>
        <Text size="1" color="gray">
          Test card: 4242 4242 4242 4242
        </Text>

        <TextField.Root
          placeholder="Card number"
          value={cardNumber}
          data-testid="embed-card-number-input"
          onChange={(e) => setCardNumber(e.target.value)}
        />

        <Button data-testid="embed-card-submit" onClick={handleSubmit}>
          Save card
        </Button>

        {accepted && (
          <Callout.Root color="green" size="1" data-testid="embed-card-status">
            <Callout.Text>Card ending {accepted} saved.</Callout.Text>
          </Callout.Root>
        )}

        {error && (
          <Callout.Root color="red" size="1" data-testid="embed-card-error">
            <Callout.Text>{error}</Callout.Text>
          </Callout.Root>
        )}
      </Flex>
    </Box>
  );
}
