import { Navigate, Outlet } from "react-router-dom";
import { hasRole, useCurrentUser } from "../store/useAppStore";
import type { Role } from "../types";

// A layout route: not logged in at all -> send to /login. Logged in but
// missing every allowed role -> send back to the storefront instead of a
// blank/broken page. Omitting `roles` just requires *some* logged-in user,
// of any role.
export function ProtectedRoute({ roles }: { roles?: Role[] }) {
  const user = useCurrentUser();
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !hasRole(user, ...roles)) return <Navigate to="/" replace />;
  return <Outlet />;
}
