import { Outlet } from "react-router-dom";
import { NavBar } from "./NavBar";

// The normal app chrome. Routes that are meant to stand on their own — the
// printable invoice (opened in a new tab) and the embedded card widget
// (loaded inside an iframe) — are deliberately mounted outside this layout,
// so they render with no nav bar.
export function AppLayout() {
  return (
    <>
      <NavBar />
      <Outlet />
    </>
  );
}
