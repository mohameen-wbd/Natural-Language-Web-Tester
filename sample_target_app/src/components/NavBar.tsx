import { Badge, Box, Button, Flex, Text } from "@radix-ui/themes";
import { Link, useNavigate } from "react-router-dom";
import { useAppStore, useCurrentUser } from "../store/useAppStore";

export function NavBar() {
  const user = useCurrentUser();
  const cartCount = useAppStore((s) => s.cart.reduce((sum, c) => sum + c.quantity, 0));
  const logout = useAppStore((s) => s.logout);
  const navigate = useNavigate();

  return (
    <Box style={{ borderBottom: "1px solid var(--gray-5)" }} py="3" px="5">
      <Flex align="center" justify="between">
        <Link to="/" data-testid="nav-brand">
          <Text size="5" weight="bold">
            Northwind Goods
          </Text>
        </Link>

        <Flex align="center" gap="4">
          <Link to="/" data-testid="nav-shop">
            Shop
          </Link>

          {user?.role === "customer" && (
            <>
              <Link to="/cart" data-testid="nav-cart">
                Cart{cartCount > 0 ? ` (${cartCount})` : ""}
              </Link>
              <Link to="/orders" data-testid="nav-orders">
                My Orders
              </Link>
            </>
          )}

          {(user?.role === "admin" || user?.role === "employee") && (
            <>
              {user.role === "admin" && (
                <Link to="/admin/dashboard" data-testid="nav-dashboard">
                  Dashboard
                </Link>
              )}
              <Link to="/admin/inventory" data-testid="nav-inventory">
                Inventory
              </Link>
              <Link to="/admin/orders" data-testid="nav-admin-orders">
                Orders
              </Link>
              {user.role === "admin" && (
                <Link to="/admin/customers" data-testid="nav-customers">
                  Customers
                </Link>
              )}
            </>
          )}

          {user ? (
            <Flex align="center" gap="2">
              <Badge data-testid="nav-account" color={user.role === "customer" ? "blue" : "purple"}>
                {user.name} · {user.role}
              </Badge>
              <Button
                size="1"
                variant="soft"
                color="gray"
                data-testid="nav-logout"
                onClick={() => {
                  logout();
                  navigate("/");
                }}
              >
                Log out
              </Button>
            </Flex>
          ) : (
            <Flex align="center" gap="3">
              <Link to="/login" data-testid="nav-login">
                Log in
              </Link>
              <Button size="1" asChild>
                <Link to="/signup" data-testid="nav-signup">
                  Sign up
                </Link>
              </Button>
            </Flex>
          )}
        </Flex>
      </Flex>
    </Box>
  );
}
