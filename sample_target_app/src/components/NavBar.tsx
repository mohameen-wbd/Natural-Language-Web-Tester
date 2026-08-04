import { useState } from "react";
import { Badge, Box, Button, Flex, Text } from "@radix-ui/themes";
import { Link, useNavigate } from "react-router-dom";
import { useAppStore, useCurrentUser } from "../store/useAppStore";
import type { Role } from "../types";

interface NavLink {
  id: string;
  to: string;
  label: string;
  roles?: Role[];
  // Only shown when nobody is logged in, if true.
  anonymousOnly?: boolean;
}

// One list, rendered twice: once as the desktop link row and once inside the
// mobile drawer. Desktop test ids are `nav-<id>`, mobile ones `nav-mobile-<id>`.
const NAV_LINKS: NavLink[] = [
  { id: "shop", to: "/", label: "Shop" },
  { id: "cart", to: "/cart", label: "Cart", roles: ["customer"] },
  { id: "orders", to: "/orders", label: "My Orders", roles: ["customer"] },
  { id: "dashboard", to: "/admin/dashboard", label: "Dashboard", roles: ["admin"] },
  { id: "inventory", to: "/admin/inventory", label: "Inventory", roles: ["employee", "admin"] },
  { id: "admin-orders", to: "/admin/orders", label: "Orders", roles: ["employee", "admin"] },
  { id: "customers", to: "/admin/customers", label: "Customers", roles: ["admin"] },
  { id: "diagnostics", to: "/diagnostics", label: "Diagnostics" },
];

export function NavBar() {
  const user = useCurrentUser();
  const cartCount = useAppStore((s) => s.cart.reduce((sum, c) => sum + c.quantity, 0));
  const logout = useAppStore((s) => s.logout);
  const navigate = useNavigate();
  // Only reachable below the 768px breakpoint — the button that flips this is
  // hidden by a media query at wider viewports (see .nav-mobile-toggle).
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const links = NAV_LINKS.filter((link) => {
    if (link.anonymousOnly) return !user;
    if (!link.roles) return true;
    return !!user && link.roles.includes(user.role);
  });

  function labelFor(link: NavLink): string {
    if (link.id === "cart" && cartCount > 0) return `Cart (${cartCount})`;
    return link.label;
  }

  function handleLogout() {
    setMobileMenuOpen(false);
    logout();
    navigate("/");
  }

  return (
    <Box style={{ borderBottom: "1px solid var(--gray-5)" }} py="3" px="5">
      <Flex align="center" justify="between">
        <Link to="/" data-testid="nav-brand">
          <Text size="5" weight="bold">
            Northwind Goods
          </Text>
        </Link>

        {/* Desktop: the full link row. Hidden under 768px. */}
        <div className="nav-desktop-links">
          {links.map((link) => (
            <Link key={link.id} to={link.to} data-testid={`nav-${link.id}`}>
              {labelFor(link)}
            </Link>
          ))}

          {user ? (
            <Flex align="center" gap="2">
              <Badge data-testid="nav-account" color={user.role === "customer" ? "blue" : "purple"}>
                {user.name} · {user.role}
              </Badge>
              <Button size="1" variant="soft" color="gray" data-testid="nav-logout" onClick={handleLogout}>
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
        </div>

        {/* Mobile: a hamburger button that only exists under 768px. */}
        <Button
          className="nav-mobile-toggle"
          variant="soft"
          color="gray"
          data-testid="nav-mobile-menu-button"
          aria-expanded={mobileMenuOpen}
          aria-label="Toggle navigation menu"
          onClick={() => setMobileMenuOpen((open) => !open)}
        >
          ☰ Menu
        </Button>
      </Flex>

      {mobileMenuOpen && (
        <div className="nav-mobile-drawer" data-testid="nav-mobile-drawer">
          <Flex direction="column" gap="3" mt="3">
            {links.map((link) => (
              <Link
                key={link.id}
                to={link.to}
                data-testid={`nav-mobile-${link.id}`}
                onClick={() => setMobileMenuOpen(false)}
              >
                {labelFor(link)}
              </Link>
            ))}

            {user ? (
              <Button size="1" variant="soft" color="gray" data-testid="nav-mobile-logout" onClick={handleLogout}>
                Log out
              </Button>
            ) : (
              <Link to="/login" data-testid="nav-mobile-login" onClick={() => setMobileMenuOpen(false)}>
                Log in
              </Link>
            )}

            <Button
              size="1"
              variant="ghost"
              color="gray"
              data-testid="nav-mobile-close"
              onClick={() => setMobileMenuOpen(false)}
            >
              Close menu
            </Button>
          </Flex>
        </div>
      )}
    </Box>
  );
}
