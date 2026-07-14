import { useState } from "react";
import { Link } from "react-router-dom";
import { Badge, Box, Button, Callout, Card, Flex, Grid, Heading, Text, TextField } from "@radix-ui/themes";
import { useAppStore, useCurrentUser } from "../store/useAppStore";
import { formatCurrency } from "../lib/format";

export function StorefrontPage() {
  const products = useAppStore((s) => s.products);
  const addToCart = useAppStore((s) => s.addToCart);
  const user = useCurrentUser();
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; message: string }>>({});

  function quantityFor(productId: string): number {
    return quantities[productId] ?? 1;
  }

  function handleAddToCart(productId: string) {
    if (!user) {
      setFeedback((f) => ({ ...f, [productId]: { ok: false, message: "Log in as a customer to add items to your cart." } }));
      return;
    }
    if (user.role !== "customer") {
      setFeedback((f) => ({ ...f, [productId]: { ok: false, message: "Employee and admin accounts can't place orders." } }));
      return;
    }
    const result = addToCart(productId, quantityFor(productId));
    setFeedback((f) => ({
      ...f,
      [productId]: result.ok ? { ok: true, message: "Added to cart." } : { ok: false, message: result.error },
    }));
  }

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Shop
      </Heading>
      <Grid columns={{ initial: "1", sm: "2", md: "3" }} gap="4">
        {products.map((product) => {
          const outOfStock = product.stock === 0;
          const lowStock = product.stock > 0 && product.stock <= 5;
          const productFeedback = feedback[product.id];
          return (
            <Card key={product.id} data-testid={`product-card-${product.id}`}>
              <Flex direction="column" gap="2">
                <Flex justify="between" align="start">
                  <Heading size="3">{product.name}</Heading>
                  <Badge color="gray">{product.category}</Badge>
                </Flex>
                <Text size="2" color="gray">
                  {product.description}
                </Text>
                <Flex justify="between" align="center">
                  <Text size="4" weight="bold">
                    {formatCurrency(product.price)}
                  </Text>
                  {outOfStock ? (
                    <Badge color="red" data-testid={`product-stock-badge-${product.id}`}>
                      Out of stock
                    </Badge>
                  ) : lowStock ? (
                    <Badge color="orange" data-testid={`product-stock-badge-${product.id}`}>
                      Only {product.stock} left
                    </Badge>
                  ) : (
                    <Badge color="green" data-testid={`product-stock-badge-${product.id}`}>
                      In stock
                    </Badge>
                  )}
                </Flex>

                <Flex gap="2" align="center">
                  <TextField.Root
                    type="number"
                    min={1}
                    max={Math.max(product.stock, 1)}
                    value={quantityFor(product.id)}
                    disabled={outOfStock}
                    data-testid={`product-qty-${product.id}`}
                    style={{ width: 72 }}
                    onChange={(e) =>
                      setQuantities((q) => ({ ...q, [product.id]: Math.max(1, Number(e.target.value) || 1) }))
                    }
                  />
                  <Button
                    disabled={outOfStock}
                    data-testid={`product-add-${product.id}`}
                    onClick={() => handleAddToCart(product.id)}
                  >
                    Add to cart
                  </Button>
                </Flex>

                {productFeedback && (
                  <Callout.Root
                    color={productFeedback.ok ? "green" : "red"}
                    size="1"
                    data-testid={`product-feedback-${product.id}`}
                  >
                    <Callout.Text>
                      {productFeedback.message}
                      {!productFeedback.ok && !user && (
                        <>
                          {" "}
                          <Link to="/login">Log in</Link>
                        </>
                      )}
                    </Callout.Text>
                  </Callout.Root>
                )}
              </Flex>
            </Card>
          );
        })}
      </Grid>
    </Box>
  );
}
