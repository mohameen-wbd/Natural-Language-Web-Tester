import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Box, Button, Callout, Card, Flex, Heading, Text, TextField } from "@radix-ui/themes";
import { useAppStore } from "../store/useAppStore";

export function SignupPage() {
  const signup = useAppStore((s) => s.signup);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError("Passwords don't match.");
      return;
    }
    const result = signup(name, email, password);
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
            <Heading size="5">Create an account</Heading>

            <form onSubmit={handleSubmit} data-testid="signup-form">
              <Flex direction="column" gap="3">
                <Flex direction="column" gap="1">
                  <Text as="label" size="2" weight="medium" htmlFor="signup-name">
                    Full name
                  </Text>
                  <TextField.Root
                    id="signup-name"
                    data-testid="signup-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Jamie Rivera"
                    required
                  />
                </Flex>

                <Flex direction="column" gap="1">
                  <Text as="label" size="2" weight="medium" htmlFor="signup-email">
                    Email
                  </Text>
                  <TextField.Root
                    id="signup-email"
                    data-testid="signup-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </Flex>

                <Flex direction="column" gap="1">
                  <Text as="label" size="2" weight="medium" htmlFor="signup-password">
                    Password
                  </Text>
                  <TextField.Root
                    id="signup-password"
                    data-testid="signup-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    required
                  />
                </Flex>

                <Flex direction="column" gap="1">
                  <Text as="label" size="2" weight="medium" htmlFor="signup-confirm-password">
                    Confirm password
                  </Text>
                  <TextField.Root
                    id="signup-confirm-password"
                    data-testid="signup-confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    required
                  />
                </Flex>

                {error && (
                  <Callout.Root color="red" data-testid="signup-error">
                    <Callout.Text>{error}</Callout.Text>
                  </Callout.Root>
                )}

                <Button type="submit" data-testid="signup-submit">
                  Sign up
                </Button>
              </Flex>
            </form>

            <Text size="2">
              Already have an account? <Link to="/login" data-testid="signup-login-link">Log in</Link>
            </Text>
          </Flex>
        </Card>
      </Box>
    </Flex>
  );
}
