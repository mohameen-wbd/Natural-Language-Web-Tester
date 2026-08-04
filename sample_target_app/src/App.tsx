import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AppLayout } from "./components/AppLayout";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { LoginPage } from "./pages/LoginPage";
import { SignupPage } from "./pages/SignupPage";
import { StorefrontPage } from "./pages/StorefrontPage";
import { CartPage } from "./pages/CartPage";
import { CheckoutPage } from "./pages/CheckoutPage";
import { OrdersPage } from "./pages/OrdersPage";
import { DiagnosticsPage } from "./pages/DiagnosticsPage";
import { InvoicePage } from "./pages/InvoicePage";
import { CardWidgetPage } from "./pages/embed/CardWidgetPage";
import { DashboardPage } from "./pages/admin/DashboardPage";
import { InventoryPage } from "./pages/admin/InventoryPage";
import { OrdersAdminPage } from "./pages/admin/OrdersAdminPage";
import { CustomersPage } from "./pages/admin/CustomersPage";
import { NotFoundPage } from "./pages/NotFoundPage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Chrome-less routes: one is opened in a new tab, one is loaded in an
            iframe. Both are same-origin pages of this same app. */}
        <Route path="/invoice/:orderId" element={<InvoicePage />} />
        <Route path="/embed/card-widget" element={<CardWidgetPage />} />

        {/* Everything else renders inside the nav bar layout. */}
        <Route element={<AppLayout />}>
          <Route path="/" element={<StorefrontPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/diagnostics" element={<DiagnosticsPage />} />

          {/* Any logged-in customer. */}
          <Route element={<ProtectedRoute roles={["customer"]} />}>
            <Route path="/cart" element={<CartPage />} />
            <Route path="/checkout" element={<CheckoutPage />} />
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
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
