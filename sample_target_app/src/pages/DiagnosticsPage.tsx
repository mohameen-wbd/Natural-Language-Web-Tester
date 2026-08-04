import { useState } from "react";
import { Badge, Box, Button, Callout, Card, Flex, Heading, Text } from "@radix-ui/themes";

// Deliberately broken-on-demand page: nothing here fails until you press a
// button, but when you do it fails the way a real bug would — an uncaught
// exception escaping an event handler, or a console error. Both messages are
// fixed strings so a test can assert on them exactly.
export const DIAGNOSTICS_ERROR_MESSAGE =
  "Northwind Goods diagnostics: simulated client-side failure (order-total widget)";
export const DIAGNOSTICS_CONSOLE_ERROR_MESSAGE =
  "Northwind Goods diagnostics: simulated console error (pricing-service unavailable)";

export function DiagnosticsPage() {
  const [consoleErrorCount, setConsoleErrorCount] = useState(0);

  function handleTriggerError() {
    // Thrown synchronously out of the click handler, so it surfaces to the
    // browser as an uncaught error (a `pageerror`) rather than being turned
    // into a friendly React error state.
    throw new Error(DIAGNOSTICS_ERROR_MESSAGE);
  }

  function handleConsoleError() {
    console.error(DIAGNOSTICS_CONSOLE_ERROR_MESSAGE);
    setConsoleErrorCount((count) => count + 1);
  }

  return (
    <Box p="5">
      <Heading size="6" mb="2">
        Diagnostics
      </Heading>
      <Text size="2" color="gray" data-testid="diagnostics-intro">
        Internal tools for reproducing front-end faults. Nothing on this page touches your cart or
        your orders.
      </Text>

      <Flex direction="column" gap="4" mt="4" style={{ maxWidth: 640 }}>
        <Card data-testid="diagnostics-uncaught-error-card">
          <Flex direction="column" gap="2" align="start">
            <Heading size="3">Uncaught exception</Heading>
            <Text size="2" color="gray">
              Throws inside the click handler. The page keeps rendering; the browser reports the
              error.
            </Text>
            <Button color="red" data-testid="diagnostics-trigger-error" onClick={handleTriggerError}>
              Trigger a client-side error
            </Button>
          </Flex>
        </Card>

        <Card data-testid="diagnostics-console-error-card">
          <Flex direction="column" gap="2" align="start">
            <Heading size="3">Console error</Heading>
            <Text size="2" color="gray">
              Logs an error to the console without breaking anything, and counts how many times it
              has been logged.
            </Text>
            <Flex align="center" gap="3">
              <Button
                color="orange"
                variant="soft"
                data-testid="diagnostics-console-error"
                onClick={handleConsoleError}
              >
                Log a console error
              </Button>
              <Badge color="gray" data-testid="diagnostics-console-error-count">
                Logged {consoleErrorCount} time{consoleErrorCount === 1 ? "" : "s"}
              </Badge>
            </Flex>
            {consoleErrorCount > 0 && (
              <Callout.Root color="orange" size="1" data-testid="diagnostics-console-error-note">
                <Callout.Text>Last logged: {DIAGNOSTICS_CONSOLE_ERROR_MESSAGE}</Callout.Text>
              </Callout.Root>
            )}
          </Flex>
        </Card>
      </Flex>
    </Box>
  );
}
