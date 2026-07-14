import { Link } from "react-router-dom";
import { Box, Heading, Text } from "@radix-ui/themes";

export function NotFoundPage() {
  return (
    <Box p="5" data-testid="not-found-page">
      <Heading size="6" mb="2">
        Page not found
      </Heading>
      <Text>
        <Link to="/">Back to the shop</Link>
      </Text>
    </Box>
  );
}
