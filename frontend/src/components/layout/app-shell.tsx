"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  Bot,
  ChevronRight,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  UserCheck,
  X,
} from "lucide-react";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { useHealth, usePing } from "@/lib/api/hooks";
import { StatusBadge } from "./status-badge";

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

const NAV_ITEMS = [
  {
    href: "/agents",
    label: "Agents",
    icon: Bot,
    match: (pathname: string) => pathname.startsWith("/agents"),
  },
  {
    href: "/knowledge",
    label: "Knowledge",
    icon: BookOpen,
    match: (pathname: string) => pathname.startsWith("/knowledge"),
  },
  {
    href: "/settings/profile",
    label: "Settings & Profile",
    icon: Settings,
    match: (pathname: string) => pathname.startsWith("/settings"),
  },
];

function ConnectionStatusBadge() {
  const ping = usePing();
  const health = useHealth();

  if (ping.isPending || health.isPending) {
    return <StatusBadge tone="running" label="Checking API" icon="spinner" />;
  }

  if (ping.isError) {
    return <StatusBadge tone="failed" label="API unreachable" icon="offline" />;
  }

  if (health.isError) {
    return <StatusBadge tone="waiting" label="API initializing (503)" />;
  }

  if (health.data?.status === "degraded") {
    return <StatusBadge tone="waiting" label="Backend degraded (503)" />;
  }

  if (health.data?.status === "healthy" || ping.data?.status === "pong") {
    return <StatusBadge tone="success" label="API connected" />;
  }

  return <StatusBadge tone="neutral" label="Status unknown" />;
}

function SidebarNav({
  pathname,
  collapsed = false,
  onNavigate,
}: {
  pathname: string;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const { identity } = useMockAuth();

  return (
    <div className="flex h-full flex-col justify-between bg-white">
      <div>
        <div
          className={`flex h-14 items-center border-b border-slate-200 ${
            collapsed ? "justify-center px-2" : "gap-2.5 px-4"
          }`}
          title={collapsed ? "Base Agent · Builder Workspace" : undefined}
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-xs font-semibold text-white">
            BA
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-slate-900">Base Agent</p>
              <p className="truncate text-[11px] text-slate-500">Builder Workspace</p>
            </div>
          )}
        </div>

        <nav
          aria-label="Workspace navigation"
          className={collapsed ? "flex flex-col items-center gap-1.5 p-2" : "space-y-1 p-3"}
        >
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                aria-label={item.label}
                title={collapsed ? item.label : undefined}
                className={`flex items-center rounded-md border text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-1 ${
                  collapsed
                    ? "h-10 w-10 justify-center p-0"
                    : "gap-2.5 px-3 py-2"
                } ${
                  active
                    ? "border-indigo-200 bg-indigo-50 text-indigo-700"
                    : "border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {!collapsed && <span>{item.label}</span>}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className={`border-t border-slate-200 ${collapsed ? "flex justify-center p-2" : "p-3"}`}>
        <Link
          href="/settings/profile"
          onClick={onNavigate}
          aria-label={collapsed ? `Demo identity: ${identity.userId} (${identity.role})` : undefined}
          title={collapsed ? `Demo identity: ${identity.userId} (${identity.role})` : undefined}
          className={`rounded-md border border-slate-200 bg-slate-50 transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
            collapsed
              ? "flex h-10 w-10 items-center justify-center p-0"
              : "block p-2.5 text-left"
          }`}
        >
          {collapsed ? (
            <UserCheck className="h-4 w-4 text-indigo-600" aria-hidden="true" />
          ) : (
            <>
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                <UserCheck className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                <span>Demo identity</span>
              </div>
              <p className="mt-1 truncate font-mono text-xs font-medium text-slate-900">
                {identity.userId}
              </p>
              <p className="text-[11px] text-slate-500">Role: {identity.role}</p>
            </>
          )}
        </Link>
      </div>
    </div>
  );
}

export function AppShell({
  title,
  description,
  breadcrumbs,
  actions,
  fullHeight = false,
  fluid = false,
  defaultSidebarCollapsed = false,
  children,
}: {
  title: string;
  description?: string;
  breadcrumbs: BreadcrumbItem[];
  actions?: React.ReactNode;
  fullHeight?: boolean;
  fluid?: boolean;
  defaultSidebarCollapsed?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(!defaultSidebarCollapsed);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (mobileMenuOpen) {
      wasOpenRef.current = true;
      closeButtonRef.current?.focus();

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          setMobileMenuOpen(false);
        }
      };
      window.addEventListener("keydown", handleKeyDown);
      return () => window.removeEventListener("keydown", handleKeyDown);
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      menuButtonRef.current?.focus();
    }
  }, [mobileMenuOpen]);

  return (
    <div
      className={`flex bg-slate-50 text-slate-900 ${
        fullHeight ? "h-dvh overflow-hidden" : "min-h-screen"
      }`}
    >
      {/* Desktop collapsible left navigation rail (224px expanded / 64px icon strip collapsed) */}
      <aside
        data-collapsed={desktopSidebarOpen ? "false" : "true"}
        className={`hidden shrink-0 border-r border-slate-200 bg-white transition-[width] duration-150 md:block ${
          desktopSidebarOpen ? "w-56" : "w-16"
        }`}
      >
        <SidebarNav pathname={pathname} collapsed={!desktopSidebarOpen} />
      </aside>

      {/* Mobile navigation drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-50 flex w-64 max-w-[80vw] flex-col bg-white shadow-xl">
            <div className="flex items-center justify-end border-b border-slate-200 px-3 py-2">
              <button
                ref={closeButtonRef}
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                <span>Close</span>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <SidebarNav
                pathname={pathname}
                onNavigate={() => setMobileMenuOpen(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Main content area */}
      <div
        className={`flex min-w-0 flex-1 flex-col ${
          fullHeight ? "min-h-0 overflow-hidden" : ""
        }`}
      >
        <header
          className={`shrink-0 border-b border-slate-200 bg-white ${
            fullHeight ? "px-4 py-2.5 sm:px-5" : "px-4 py-3 sm:px-6"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <button
                ref={menuButtonRef}
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-expanded={mobileMenuOpen}
                aria-label="Open navigation menu"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 md:hidden"
              >
                <Menu className="h-4 w-4" aria-hidden="true" />
                <span>Menu</span>
              </button>

              <button
                type="button"
                onClick={() => setDesktopSidebarOpen((prev) => !prev)}
                aria-expanded={desktopSidebarOpen}
                aria-label={desktopSidebarOpen ? "Collapse workspace sidebar" : "Expand workspace sidebar"}
                title={desktopSidebarOpen ? "Collapse workspace sidebar" : "Expand workspace sidebar"}
                className="hidden h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 md:inline-flex"
              >
                {desktopSidebarOpen ? (
                  <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-slate-500">
                {breadcrumbs.map((crumb, idx) => (
                  <React.Fragment key={`${crumb.label}-${idx}`}>
                    {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />}
                    {crumb.href ? (
                      <Link
                        href={crumb.href}
                        className="rounded hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                      >
                        {crumb.label}
                      </Link>
                    ) : (
                      <span className="font-medium text-slate-700">{crumb.label}</span>
                    )}
                  </React.Fragment>
                ))}
              </nav>
            </div>

            <ConnectionStatusBadge />
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold tracking-tight text-slate-900 sm:text-xl">
                {title}
              </h1>
              {description && !fullHeight && (
                <p className="mt-0.5 text-sm text-slate-600">{description}</p>
              )}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          </div>
        </header>

        <main
          className={
            fullHeight
              ? "flex min-h-0 flex-1 flex-col overflow-hidden p-0"
              : "flex-1 p-4 sm:p-6"
          }
        >
          <div
            className={
              fluid
                ? "flex min-h-0 w-full flex-1 flex-col"
                : "mx-auto max-w-6xl"
            }
          >
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
