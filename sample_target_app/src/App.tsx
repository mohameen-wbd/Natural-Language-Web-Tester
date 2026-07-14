import { BrowserRouter, Route, Routes } from "react-router-dom";
import { NavBar } from "./components/NavBar";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { LoginPage } from "./pages/LoginPage";
import { SignupPage } from "./pages/SignupPage";
import { StorefrontPage } from "./pages/StorefrontPage";
import { CartPage } from "./pages/CartPage";
import { OrdersPage } from "./pages/OrdersPage";
import { DashboardPage } from "./pages/admin/DashboardPage";
import { InventoryPage } from "./pages/admin/InventoryPage";
import { OrdersAdminPage } from "./pages/admin/OrdersAdminPage";
import { CustomersPage } from "./pages/admin/CustomersPage";
import { NotFoundPage } from "./pages/NotFoundPage";

export function App() {
  return (
    <BrowserRouter>
      <NavBar />
      <Routes>
        <Route path="/" element={<StorefrontPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />

        {/* Any logged-in customer. */}
        <Route element={<ProtectedRoute roles={["customer"]} />}>
          <Route path="/cart" element={<CartPage />} />
          <Route path="/orders" element={<OrdersPage />} />
        </Route>

        {/* Employee and admin share inventory + order management. */}
        <Route element={<ProtectedRoute roles={["employee", "admin"]} />}>
          <Route path="/admin/inventory" element={<InventoryPage />} />
          <Route path="/admin/orders" element={<OrdersAdminPage />} />
        </Route>

        {/* Sales figures and the customer list are admin-only. */}
        <Route element={<ProtectedRoute roles={["admin"]} />}>
          <Route path="/admin/dashboard" element={<DashboardPage />} />
          <Route path="/admin/customers" element={<CustomersPage />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  );
}
