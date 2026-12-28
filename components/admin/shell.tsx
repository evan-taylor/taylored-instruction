"use client";
import {
  IconArrowBoxLeft,
  IconBarsThree,
  IconBell,
  IconBook,
  IconBuildings,
  IconCalendarDays,
  IconChart3,
  IconCrossMedium,
  IconEmail1,
  IconFilePdf,
  IconGift1,
  IconGraduateCap,
  IconKey2,
  IconLayoutDashboard,
  IconMedal,
  IconPackage,
  IconReceiptBill,
  IconRobot,
  IconSquareArrowTopRight,
  IconStore1,
  IconSubscriptionTick2,
  IconTicket,
  IconUserDuo,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useAuthActions } from "@convex-dev/auth/react";
import { Sheet, VisuallyHidden } from "@silk-hq/components";
import { useQuery } from "convex/react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type * as React from "react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { SILK_LICENSE } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/page-header";
import { usePressOrigin } from "@/components/ui/use-press-origin";
import { api } from "@/convex/_generated/api";
import { useLoginHref } from "@/hooks/useLoginHref";
import { useProfile } from "@/hooks/useProfile";
import { isAdminEmail } from "@/lib/admin";
import { cn } from "@/lib/utils";

type NavItem = {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  badge?: "attention";
};
/** Ordered by how often staff open each page: daily work first, setup last. */
const NAV: { group?: string; items: NavItem[] }[] = [
  {
    items: [
      { label: "Dashboard", href: "/admin", icon: IconLayoutDashboard },
      { label: "Sessions", href: "/admin/sessions", icon: IconCalendarDays },
      {
        label: "Registrations",
        href: "/admin/registrations",
        icon: IconUserDuo,
      },
      {
        label: "Student certificates",
        href: "/admin/student-certificates",
        icon: IconMedal,
      },
      {
        label: "Groups & invoices",
        href: "/admin/groups",
        icon: IconBuildings,
      },
      {
        label: "Activity & attention",
        href: "/admin/registration-activity",
        icon: IconBell,
        badge: "attention",
      },
    ],
  },
  {
    group: "Shop",
    items: [
      { label: "Orders", href: "/admin/shop/orders", icon: IconReceiptBill },
      { label: "Products", href: "/admin/shop", icon: IconPackage },
      { label: "Inventory", href: "/admin/shop/inventory", icon: IconStore1 },
      { label: "Profit", href: "/admin/shop/profit", icon: IconChart3 },
    ],
  },
  {
    group: "Setup",
    items: [
      {
        label: "Instructors",
        href: "/admin/instructors",
        icon: IconGraduateCap,
      },
      {
        label: "Certifications",
        href: "/admin/certifications",
        icon: IconSubscriptionTick2,
      },
      {
        label: "Materials & keycodes",
        href: "/admin/materials",
        icon: IconKey2,
      },
      { label: "Coupons", href: "/admin/coupons", icon: IconTicket },
      { label: "Account credit", href: "/admin/credits", icon: IconGift1 },
      { label: "Course templates", href: "/admin/courses", icon: IconBook },
      {
        label: "Registration emails",
        href: "/admin/registration-emails",
        icon: IconEmail1,
      },
      {
        label: "Site documents",
        href: "/admin/site-documents",
        icon: IconFilePdf,
      },
    ],
  },
  {
    group: "Tools",
    items: [
      { label: "Agent access", href: "/admin/agent-access", icon: IconRobot },
    ],
  },
];
/** Links out of the admin workspace, kept apart from the page navigation. */
const SECONDARY: NavItem[] = [
  {
    label: "Instructor workspace",
    href: "/instructor/sessions",
    icon: IconUserDuo,
  },
  { label: "View site", href: "/", icon: IconSquareArrowTopRight },
];

function isActive(pathname: string, href: string) {
  return href === "/admin"
    ? pathname === "/admin"
    : pathname === href || pathname.startsWith(`${href}/`);
}

const NAV_HREFS = NAV.flatMap((section) => section.items.map((i) => i.href));

/** The most specific nav entry for the page, so /admin/shop/orders is not also Products. */
function activeHref(pathname: string) {
  return NAV_HREFS.filter((href) => isActive(pathname, href)).sort(
    (a, b) => b.length - a.length
  )[0];
}

function NavLink({
  item,
  active,
  count,
}: {
  item: NavItem;
  active: boolean;
  count?: number;
}) {
  const Icon = item.icon;
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "group flex min-h-10 items-center gap-3 rounded-md px-3 py-2 font-medium text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40",
        active
          ? "bg-primary/10 text-primary"
          : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
      )}
      href={item.href}
    >
      <Icon
        aria-hidden={true}
        className={cn(
          "h-4 w-4 shrink-0",
          active ? "text-primary" : "text-slate-400 group-hover:text-slate-600"
        )}
      />
      <span className="truncate">{item.label}</span>
      {count ? (
        <span className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 py-0.5 font-semibold text-white text-xs tabular-nums leading-none">
          {count}
        </span>
      ) : null}
    </Link>
  );
}

function NavGroups({
  pathname,
  attentionCount,
}: {
  pathname: string;
  attentionCount: number;
}) {
  const current = activeHref(pathname);
  return (
    <div className="space-y-6">
      {NAV.map((section) => (
        <div key={section.group ?? "main"}>
          {section.group ? (
            <p className="mb-1.5 px-3 font-semibold text-slate-500 text-xs uppercase tracking-wider">
              {section.group}
            </p>
          ) : null}
          <ul className="list-none space-y-0.5 p-0">
            {section.items.map((item) => (
              <li key={item.href}>
                <NavLink
                  active={item.href === current}
                  count={item.badge === "attention" ? attentionCount : 0}
                  item={item}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Brand() {
  return (
    <Link
      className="flex items-center gap-3 rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
      href="/admin"
    >
      <Image
        alt="Taylored Instruction"
        className="h-7 w-auto"
        height={28}
        priority
        src="/horizontal-logo-black.png"
        width={96}
      />
      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600 text-xs uppercase tracking-wide">
        Admin
      </span>
    </Link>
  );
}

function AccountRow({ email }: { email: string | null }) {
  const { signOut } = useAuthActions();
  const router = useRouter();
  const initial = (email ?? "?").charAt(0).toUpperCase();
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <span
        aria-hidden="true"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary text-sm"
      >
        {initial}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-slate-900 text-sm">
          {email ?? "Signed in"}
        </p>
        <Link
          className="text-slate-500 text-xs underline-offset-2 hover:text-slate-900 hover:underline"
          href="/my-account"
        >
          My account
        </Link>
      </div>
      <button
        aria-label="Sign out"
        className="-my-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
        onClick={async () => {
          await signOut();
          router.push("/");
        }}
        title="Sign out"
        type="button"
      >
        <IconArrowBoxLeft aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}

function SidebarContent({
  pathname,
  attentionCount,
  email,
}: {
  pathname: string;
  attentionCount: number;
  email: string | null;
}) {
  return (
    <>
      <nav aria-label="Admin" className="flex-1 overflow-y-auto px-3 py-4">
        <NavGroups attentionCount={attentionCount} pathname={pathname} />
      </nav>
      <div className="border-slate-200 border-t px-3 py-3">
        <ul className="mb-2 list-none space-y-0.5 p-0">
          {SECONDARY.map((item) => (
            <li key={item.href}>
              <NavLink active={false} item={item} />
            </li>
          ))}
        </ul>
        <AccountRow email={email} />
      </div>
    </>
  );
}

function MobileDrawer({
  open,
  onClose,
  pathname,
  attentionCount,
  email,
}: {
  open: boolean;
  onClose: () => void;
  pathname: string;
  attentionCount: number;
  email: string | null;
}) {
  const { ref: panelRef, pressedInside } = usePressOrigin<HTMLDivElement>();
  return (
    <Sheet.Root
      license={SILK_LICENSE}
      onPresentedChange={(presented) => {
        if (!presented) {
          onClose();
        }
      }}
      presented={open}
      sheetRole="dialog"
    >
      <Sheet.Portal>
        <Sheet.View
          className="app-drawer-view"
          contentPlacement="left"
          nativeEdgeSwipePrevention
          onClickOutside={(event) => {
            event.changeDefault({ dismiss: !pressedInside.current });
          }}
          swipeOvershoot={false}
        >
          <Sheet.Backdrop className="app-sheet-backdrop" />
          <Sheet.Content
            className="app-drawer-content flex flex-col border-slate-200 border-r bg-white text-slate-900 shadow-2xl"
            ref={panelRef}
          >
            <VisuallyHidden.Root>
              <Sheet.Title>Admin navigation</Sheet.Title>
              <Sheet.Description>
                Pages of the admin workspace
              </Sheet.Description>
            </VisuallyHidden.Root>
            <div className="flex h-14 shrink-0 items-center justify-between border-slate-200 border-b px-4">
              <Brand />
              <Sheet.Trigger
                action="dismiss"
                aria-label="Close navigation"
                className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <IconCrossMedium aria-hidden="true" className="h-5 w-5" />
              </Sheet.Trigger>
            </div>
            <SidebarContent
              attentionCount={attentionCount}
              email={email}
              pathname={pathname}
            />
          </Sheet.Content>
        </Sheet.View>
      </Sheet.Portal>
    </Sheet.Root>
  );
}

function GateMessage({
  title,
  children,
  actions,
}: {
  title: string;
  children: React.ReactNode;
  actions: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-slate-50">
      <header className="flex h-14 items-center border-slate-200 border-b bg-white px-4 sm:px-6">
        <Brand />
      </header>
      <div className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
        <h1 className="font-bold text-2xl text-slate-900">{title}</h1>
        <p className="mt-2 text-slate-600">{children}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          {actions}
        </div>
      </div>
    </div>
  );
}

function Gate({ children }: { children: React.ReactNode }): React.ReactNode {
  const { loading, session, email } = useProfile();
  const loginUrl = useLoginHref();
  if (loading) {
    return (
      <div
        aria-busy="true"
        className="flex min-h-dvh bg-slate-50"
        role="status"
      >
        <span className="sr-only">Checking your sign-in…</span>
        <div className="hidden h-dvh w-64 shrink-0 space-y-3 border-slate-200 border-r bg-white p-5 lg:block">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="mt-6 h-4 w-20" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
        <div className="mx-auto w-full max-w-5xl space-y-4 p-8">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-96" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-64" />
        </div>
      </div>
    );
  }
  if (!session) {
    return (
      <GateMessage
        actions={<Button href={loginUrl}>Sign in</Button>}
        title="Staff sign-in required"
      >
        Sign in with an administrator account to manage classes, registrations,
        instructors, and content.
      </GateMessage>
    );
  }
  if (!isAdminEmail(email)) {
    return (
      <GateMessage
        actions={
          <>
            <Button href="/instructor/sessions" variant="secondary">
              My sessions
            </Button>
            <Button href="/my-account">My account</Button>
          </>
        }
        title="Access restricted"
      >
        {email} is not an administrator. Instructors can open their assigned
        sessions instead.
      </GateMessage>
    );
  }
  return children;
}

function AttentionAware({
  children,
}: {
  children: (count: number) => React.ReactNode;
}) {
  const attention = useQuery(api.registrationOperations.attention);
  const count = attention
    ? attention.emails.length +
      attention.payments.length +
      attention.refunds.length +
      attention.invoices.length +
      attention.requests.length
    : 0;
  return children(count);
}

function Workspace({
  children,
  attentionCount,
}: {
  children: React.ReactNode;
  attentionCount: number;
}) {
  const pathname = usePathname() ?? "/admin";
  const { email } = useProfile();
  const [drawer, setDrawer] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: close the drawer whenever the route changes
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);
  return (
    <div className="flex min-h-dvh bg-slate-50">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-slate-200 border-r bg-white lg:flex">
        <div className="flex h-14 shrink-0 items-center border-slate-200 border-b px-5">
          <Brand />
        </div>
        <SidebarContent
          attentionCount={attentionCount}
          email={email}
          pathname={pathname}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center justify-between border-slate-200 border-b bg-white px-4 lg:hidden">
          <Brand />
          <button
            aria-expanded={drawer}
            aria-label="Open navigation"
            className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
            onClick={() => setDrawer(true)}
            type="button"
          >
            <IconBarsThree aria-hidden="true" className="h-5 w-5" />
          </button>
        </header>
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          <div className="mx-auto min-w-0 max-w-[1400px]">{children}</div>
        </main>
      </div>
      <MobileDrawer
        attentionCount={attentionCount}
        email={email}
        onClose={() => setDrawer(false)}
        open={drawer}
        pathname={pathname}
      />
    </div>
  );
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  return (
    <Gate>
      <AttentionAware>
        {(attentionCount) => (
          <Workspace attentionCount={attentionCount}>{children}</Workspace>
        )}
      </AttentionAware>
    </Gate>
  );
}
