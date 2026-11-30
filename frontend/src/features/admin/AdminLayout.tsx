import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  ExternalLink,
  LogOut,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Server,
  Shield,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { useSession } from "../../lib/Session";
import "./admin.css";

export type AdminTab =
  "dashboard" | "access" | "activity" | "feedback" | "errors" | "system";
export type AdminSection = AdminTab | "users";

interface AdminLayoutProps {
  section: AdminSection;
  title: string;
  refreshing: boolean;
  onRefresh: () => void;
  onSelectTab?: (tab: AdminTab) => void;
  children: ReactNode;
}

const navItems: Array<{
  id: AdminSection;
  label: string;
  icon: typeof Shield;
}> = [
  { id: "dashboard", label: "Dashboard", icon: Shield },
  { id: "users", label: "Users / Accounts", icon: Users },
  { id: "access", label: "Access Logs", icon: Users },
  { id: "activity", label: "Activity Feed", icon: Activity },
  { id: "feedback", label: "Feedback & Support", icon: MessageSquare },
  { id: "errors", label: "Issues & Errors", icon: AlertTriangle },
  { id: "system", label: "System Stats", icon: Server },
];

export default function AdminLayout({
  section,
  title,
  refreshing,
  onRefresh,
  onSelectTab,
  children,
}: AdminLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { account, logout } = useSession();
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [userDropdown, setUserDropdown] = useState(false);

  useEffect(() => {
    if (!drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [drawerOpen]);

  useEffect(() => {
    setDrawerOpen(false);
    setUserDropdown(false);
  }, [location.pathname]);

  const selectSection = (next: AdminSection) => {
    setDrawerOpen(false);
    if (next === "users") {
      navigate("/admin/users");
      return;
    }
    if (onSelectTab) {
      onSelectTab(next);
      return;
    }
    navigate(`/admin?tab=${next}`);
  };

  return (
    <div className="admin-container">
      {drawerOpen && (
        <button
          type="button"
          className="admin-drawer-backdrop"
          aria-label="Close admin navigation"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <aside
        className={`admin-sidebar${collapsed ? " collapsed" : ""}${drawerOpen ? " is-open" : ""}`}
      >
        <div className="admin-sidebar-header">
          <div className="admin-brand">
            <Shield size={20} aria-hidden="true" />
            <span>CdMento</span>
            <span className="badge">Admin</span>
          </div>
          <button
            type="button"
            className="admin-collapse-toggle"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <PanelLeftOpen size={18} />
            ) : (
              <PanelLeftClose size={18} />
            )}
          </button>
          <button
            type="button"
            className="admin-sidebar-close"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close admin menu"
          >
            <X size={20} />
          </button>
        </div>

        <nav
          id="admin-navigation"
          className="admin-nav"
          aria-label="Admin navigation"
        >
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`admin-nav-item${section === id ? " active" : ""}`}
              onClick={() => selectSection(id)}
              aria-current={section === id ? "page" : undefined}
              title={collapsed ? label : undefined}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="admin-sidebar-footer">
          <button
            type="button"
            className="admin-nav-item"
            onClick={() => navigate("/workspace")}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Workspace</span>
          </button>
          <button
            type="button"
            className="admin-nav-item admin-logout"
            onClick={logout}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-header">
          <div className="admin-header-left">
            <button
              type="button"
              className="admin-mobile-menu"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open admin menu"
              aria-expanded={drawerOpen}
              aria-controls="admin-navigation"
            >
              <Menu size={21} />
            </button>
            <div className="admin-mobile-brand" aria-label={`Admin, ${title}`}>
              <span>Admin</span>
              <ChevronRight size={14} aria-hidden="true" />
              <span className="admin-mobile-section" title={title}>
                {title}
              </span>
            </div>
            <span className="admin-breadcrumb">
              Admin <ChevronRight size={14} aria-hidden="true" /> <b>{title}</b>
            </span>
          </div>

          <div className="admin-header-right">
            <button
              type="button"
              className="admin-btn admin-refresh-btn"
              onClick={onRefresh}
              title="Refresh admin data"
              aria-label="Refresh admin data"
              disabled={refreshing}
            >
              <RefreshCw
                size={15}
                className={refreshing ? "animate-spin" : ""}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
            <div className="admin-user-menu">
              <button
                type="button"
                className="admin-user-btn"
                onClick={() => setUserDropdown((value) => !value)}
                aria-label="Open administrator account menu"
                aria-expanded={userDropdown}
              >
                <span className="admin-avatar" aria-hidden="true">
                  A
                </span>
                <span className="admin-user-name">
                  {account?.display_name || "Admin"}
                </span>
                <ChevronRight
                  size={12}
                  className="admin-user-chevron"
                  aria-hidden="true"
                />
              </button>
              {userDropdown && (
                <div className="admin-user-dropdown">
                  <div className="admin-user-details">
                    <p className="font-bold">
                      {account?.display_name || "Admin"}
                    </p>
                    <p
                      className="admin-user-email"
                      title={account?.email || ""}
                    >
                      {account?.email}
                    </p>
                    <span className="admin-role-badge">Role: Admin</span>
                  </div>
                  <button type="button" onClick={() => navigate("/workspace")}>
                    <ExternalLink size={14} /> Back to App
                  </button>
                  <button type="button" onClick={() => navigate("/profile")}>
                    <SlidersHorizontal size={14} /> Profile Settings
                  </button>
                  <button
                    type="button"
                    className="admin-dropdown-logout"
                    onClick={logout}
                  >
                    <LogOut size={14} /> Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <div className="admin-main-content">{children}</div>
      </div>
    </div>
  );
}
