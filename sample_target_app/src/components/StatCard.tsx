import { Card, Flex, Text } from "@radix-ui/themes";

export function StatCard({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <Card data-testid={testId} size="2">
      <Flex direction="column" gap="1">
        <Text size="2" color="gray">
          {label}
        </Text>
        <Text size="6" weight="bold">
          {value}
        </Text>
      </Flex>
    </Card>
  );
}
