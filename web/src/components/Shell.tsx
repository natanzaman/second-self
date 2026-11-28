import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useOutbox } from "../lib/useOutbox";

export function Shell({ children }: { children: ReactNode }) {
  const waiting = useOutbox().filter((item) => item.state !== "recording").length;

  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <span className="nav-brand">Second Self</span>
        <NavLink to="/" end>
          <span>
            Capture
            {waiting > 0 && (
              <span className="nav-count" title="Waiting on this device to be sent">
                {waiting}
                <span className="visually-hidden"> waiting to be sent</span>
              </span>
            )}
          </span>
        </NavLink>
        <NavLink to="/timeline">Timeline</NavLink>
        <NavLink to="/search">Search</NavLink>
        <NavLink to="/settings">Settings</NavLink>
      </nav>
      <main className="shell-main">{children}</main>
    </div>
  );
}
