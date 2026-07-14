import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Box, Button, Callout, Card, Flex, Heading, Text, TextField } from "@radix-ui/themes";
import { useAppStore } from "../store/useAppStore";

const DEMO_ACCOUNTS = [
  { label: "Customer", email: "customer@northwind.test", password: "customer123" },
  { label: "Employee", email: "employee@northwind.test", password: "employee123" },
  { label: "Admin", email: "admin@northwind.test", password: "admin123" },
];

export function LoginPage() {
  const login = useAppStore((s) => s.login);
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const result = login(email, password);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    navigate("/");
  }

  return (
    <Flex justify="center" py="8" px="4">
      <Box width="100%" maxWidth="360px">
        <Card size="3">
          <Flex direction="column" gap="4">
            <Heading size="5">Log in</Heading>

            <form onSubmit={handleSubmit} data-testid="login-form">
              <Flex direction="column" gap="3">
                <Flex direction="column" gap="1">
                  <Text as="label" size="2" weight="medium" htmlFor="login-email">
                    Email
                  </Text>
                  <TextField.Root
                    id="login-email"
                    data-testid="login-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </Flex>

                <Flex direction="column" gap="1">
                  <Text as="label" size="2" weight="medium" htmlFor="login-password">
                    Password
                  </Text>
                  <TextField.Root
                    id="login-password"
                    data-testid="login-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                  />
                </Flex>

                {error && (
                  <Callout.Root color="red" data-testid="login-error">
                    <Callout.Text>{error}</Callout.Text>
                  </Callout.Root>
                )}

                <Button type="submit" data-testid="login-submit">
                  Log in
                </Button>
              </Flex>
            </form>

            <Text size="2">
              No account? <Link to="/signup" data-testid="login-signup-link">Sign up</Link>
            </Text>

            <Card variant="surface" data-testid="login-demo-accounts">
              <Flex direction="column" gap="1">
                <Text weight="medium" size="2">
                  Demo accounts
                </Text>
                {DEMO_ACCOUNTS.map((account) => (
                  <Text key={account.email} size="1">
                    {account.label}: {account.email} / {account.password}
                  </Text>
                ))}
              </Flex>
            </Card>
          </Flex>
        </Card>
      </Box>
    </Flex>
  );
}
