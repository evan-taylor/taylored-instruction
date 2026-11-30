"use client";

import { ChevronDown, Menu, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isAdminEmail } from "@/lib/admin";
import {
  AHA_COURSE_LINKS,
  RED_CROSS_COURSE_LINKS,
  TRAINING_SERVICE_LINKS,
} from "@/lib/service-links";
import { workspaceLinks } from "@/lib/workspace-navigation";
import { CartLink } from "../shop/cart-link";
import { useHeaderAccount } from "./header-account";
import { WorkspaceMenu } from "./workspace-menu";

const EXTERNAL_LINK_REGEX = /^https?:\/\//;
const REGISTER_URL = "/classes";
const REGISTER_EXTERNAL = EXTERNAL_LINK_REGEX.test(REGISTER_URL);
const NON_ID_CHARS = /[^a-z0-9]+/g;

const dropdownId = (prefix: string, label: string) =>
  `${prefix}-${label.toLowerCase().replace(NON_ID_CHARS, "-")}`;

// --- Type Definitions ---
type NavLinkItem = {
  label: string;
  href: string;
  indent?: boolean;
  type?: undefined;
};

type NavDivider = {
  label: string;
  type: "divider";
  href?: string; // Optional href for clickable dividers
  indent?: undefined;
};

type DropdownItem = NavLinkItem | NavDivider;

type NavTopLevelLink = {
  label: string;
  dropdown?: DropdownItem[];
  href?: string;
};

// Helper function for active link class
const getLinkClass = (href: string, pathname: string, isMobile = false) => {
  const baseClass = isMobile
    ? "block py-1"
    : "flex items-center text-text hover:text-primary transition-colors duration-200";
  const activeClass = isMobile
    ? "text-primary font-semibold"
    : "text-primary font-semibold";
  const isActive =
    pathname === href || (href !== "/" && pathname.startsWith(href));
  return `${baseClass} ${isActive ? activeClass : ""}`;
};

// Helper function for dropdown link active class
const getDropdownLinkClass = (href: string, pathname: string) => {
  const baseClass =
    "block px-4 py-2 hover:bg-slate-100 text-sm text-text-light transition-colors duration-200";
  const activeClass = "bg-slate-100 text-primary font-medium";
  const isActive =
    pathname === href || (href !== "/" && pathname.startsWith(href));
  return `${baseClass} ${isActive ? activeClass : ""}`;
};

const generateNavLinks = (
  isAuthenticated: boolean,
  isInstructor: boolean,
  isAdmin: boolean,
  isAligned: boolean
): NavTopLevelLink[] => [
  {
    label: "About us",
    dropdown: [
      { label: "About Taylored Instruction", href: "/about" },
      { label: "Blog", href: "/blog" },
      { label: "Contact us", href: "/contact" },
    ],
  },
  {
    label: "Classes",
    dropdown: [
      ...TRAINING_SERVICE_LINKS.filter((link) => link.href !== "/aeds"),
      {
        type: "divider",
        label: "American Heart Association courses",
      },
      ...AHA_COURSE_LINKS.map((link) => ({ ...link, indent: true })),
      {
        type: "divider",
        label: "American Red Cross courses",
      },
      ...RED_CROSS_COURSE_LINKS.map((link) => ({ ...link, indent: true })),
    ],
  },
  {
    label: "Products",
    dropdown: [
      { label: "AED sales", href: "/aeds" },
      {
        label: "Shop all products",
        href: "/shop",
      },
      {
        label: "AEDs",
        href: "/shop/category/aeds",
      },
      {
        label: "Instructor supplies",
        href: "/shop/category/instructor-supplies",
      },
    ],
  },
  {
    label:
      isAuthenticated && (isInstructor || isAdmin || isAligned)
        ? "Workspace"
        : "Instructors",
    dropdown: workspaceLinks(isAuthenticated, isInstructor, isAdmin, isAligned),
  },
];

export const MarketingHeader = () => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [activeDesktopDropdown, setActiveDesktopDropdown] = useState<
    string | null
  >(null);
  const headerRef = useRef<HTMLElement>(null);
  const pathname = usePathname() ?? "";
  const {
    signedIn: isAuthenticated,
    isInstructor,
    isAligned,
    email,
    signOut,
  } = useHeaderAccount();
  const router = useRouter();

  const navLinks = generateNavLinks(
    isAuthenticated,
    isInstructor,
    isAdminEmail(email),
    isAligned
  );

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        headerRef.current &&
        !headerRef.current.contains(event.target as Node)
      ) {
        setActiveDesktopDropdown(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const toggleDesktopDropdown = (dropdown: string) => {
    setActiveDesktopDropdown(
      activeDesktopDropdown === dropdown ? null : dropdown
    );
  };

  const closeMobileMenu = () => setIsMenuOpen(false);

  return (
    <header
      className="sticky top-0 z-50 border-slate-200 border-b bg-background/95 shadow-xs backdrop-blur-sm"
      ref={headerRef}
    >
      <div className="container py-3">
        <div className="flex items-center justify-between">
          {/* Logo */}
          <Link
            className="shrink-0"
            href="/"
            onClick={() => {
              setActiveDesktopDropdown(null);
              closeMobileMenu();
            }}
          >
            <Image
              alt="Taylored Instruction Logo"
              className="h-auto max-h-[64px] w-auto"
              height={64}
              priority
              src="/horizontal-logo-black.png"
              width={220}
            />
          </Link>

          {/* Desktop Navigation */}
          <nav className="hidden items-center space-x-6 lg:flex">
            <NavMenu
              activeDropdown={activeDesktopDropdown}
              navLinks={navLinks.slice(0, -1)}
              pathname={pathname}
              toggleDropdown={toggleDesktopDropdown}
            />
            <WorkspaceMenu onOpen={() => setActiveDesktopDropdown(null)} />

            {/* Register Button */}
            <div className="ml-4 flex items-center space-x-4">
              <CartLink />
              <Link
                className="btn btn-primary px-4 py-2 text-sm"
                href={REGISTER_URL}
                rel={REGISTER_EXTERNAL ? "noopener noreferrer" : undefined}
                target={REGISTER_EXTERNAL ? "_blank" : undefined}
              >
                Register now
              </Link>
            </div>
          </nav>

          {/* Mobile Menu Button */}
          <div className="flex items-center gap-1 lg:hidden">
            <CartLink onClick={closeMobileMenu} />
            <button
              aria-controls="mobile-menu"
              aria-expanded={isMenuOpen}
              aria-label={isMenuOpen ? "Close menu" : "Open menu"}
              className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-md text-text-light transition-colors hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary lg:hidden"
              onClick={() => setIsMenuOpen(!isMenuOpen)}
              type="button"
            >
              {isMenuOpen ? <X size={24} /> : <Menu size={24} />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Menu */}
      <div
        className={`grid bg-background-light transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none lg:hidden ${isMenuOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
        id="mobile-menu"
        inert={isMenuOpen ? undefined : true}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="container py-4">
            <MobileNavMenu
              closeMenu={closeMobileMenu}
              navLinks={navLinks}
              pathname={pathname}
            />
            <div className="mt-6 flex flex-col items-center space-y-4">
              <Link
                className="btn btn-primary w-full text-center"
                href={REGISTER_URL}
                onClick={closeMobileMenu}
                rel={REGISTER_EXTERNAL ? "noopener noreferrer" : undefined}
                target={REGISTER_EXTERNAL ? "_blank" : undefined}
              >
                Register now
              </Link>
              {isAuthenticated ? (
                <button
                  className="min-h-11 w-full rounded-md font-medium text-text-light transition-colors hover:text-primary"
                  onClick={async () => {
                    closeMobileMenu();
                    await signOut();
                    router.push("/");
                  }}
                  type="button"
                >
                  Sign out
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};

// Desktop Navigation Menu
const NavMenu = ({
  navLinks,
  activeDropdown,
  toggleDropdown,
  pathname,
}: {
  navLinks: NavTopLevelLink[];
  activeDropdown: string | null;
  toggleDropdown: (dropdown: string) => void;
  pathname: string;
}) => {
  const renderDropdownItem = (
    item: DropdownItem,
    onItemClick: () => void
  ): React.ReactNode => {
    if (item.type === "divider") {
      if (item.href) {
        const isExternal = EXTERNAL_LINK_REGEX.test(item.href);
        return (
          <Link
            className="block px-4 pt-2 pb-1 font-semibold text-[11px] text-slate-500 uppercase tracking-wide transition-colors duration-200 hover:text-primary"
            href={item.href}
            key={`divider-${item.label}`}
            onClick={onItemClick}
            {...(isExternal
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
          >
            {item.label}
          </Link>
        );
      }
      return (
        <div
          className="px-4 pt-2 pb-1 font-semibold text-[11px] text-slate-500 uppercase tracking-wide"
          key={`divider-${item.label}`}
        >
          {item.label}
        </div>
      );
    }
    if (!item.href) {
      return null;
    }
    const isExternal = EXTERNAL_LINK_REGEX.test(item.href);
    return (
      <Link
        className={`${getDropdownLinkClass(item.href, pathname)} ${item.indent ? "pl-8" : ""}`}
        href={item.href}
        key={item.label}
        onClick={onItemClick}
        {...(isExternal
          ? { target: "_blank", rel: "noopener noreferrer" }
          : {})}
      >
        {item.label}
      </Link>
    );
  };

  const renderNavLink = (link: NavTopLevelLink) => {
    if (link.dropdown) {
      return (
        <button
          aria-controls={dropdownId("nav", link.label)}
          aria-expanded={activeDropdown === link.label}
          className={`flex items-center text-text transition-colors duration-200 hover:text-primary ${
            activeDropdown === link.label ||
            link.dropdown?.some(
              (item) => item.href && pathname.startsWith(item.href)
            )
              ? "text-primary"
              : ""
          }`}
          onClick={() => toggleDropdown(link.label)}
          type="button"
        >
          {link.label}
          <ChevronDown
            className={`ml-1 transition-transform duration-200 ${activeDropdown === link.label ? "rotate-180" : ""}`}
            size={12}
          />
        </button>
      );
    }
    if (link.href) {
      return (
        <Link className={getLinkClass(link.href, pathname)} href={link.href}>
          {link.label}
        </Link>
      );
    }
    return <span>{link.label}</span>;
  };

  return (
    <>
      {navLinks.map((link) => (
        <div className="relative" key={link.label}>
          {renderNavLink(link)}

          {link.dropdown ? (
            <div
              className="absolute left-0 z-20 mt-2 max-h-[calc(100dvh-6rem)] w-64 origin-top-left overflow-y-auto overscroll-contain rounded-md bg-white py-1 shadow-lg ring-1 ring-black/5 focus:outline-hidden"
              hidden={activeDropdown !== link.label}
              id={dropdownId("nav", link.label)}
            >
              {link.dropdown.map((item) =>
                renderDropdownItem(item, () => toggleDropdown(link.label))
              )}
            </div>
          ) : null}
        </div>
      ))}
    </>
  );
};

// Mobile Navigation Menu
const MobileNavMenu = ({
  navLinks,
  closeMenu,
  pathname,
}: {
  navLinks: NavTopLevelLink[];
  closeMenu: () => void;
  pathname: string;
}) => {
  const [openMobileDropdown, setOpenMobileDropdown] = useState<string | null>(
    null
  );

  const toggleMobileDropdown = (dropdown: string) => {
    setOpenMobileDropdown(openMobileDropdown === dropdown ? null : dropdown);
  };

  const renderDropdownItem = (item: DropdownItem) => {
    if (item.type === "divider") {
      if (item.href) {
        const isExternal = EXTERNAL_LINK_REGEX.test(item.href);
        return (
          <Link
            className="block pt-2 pb-1 font-semibold text-[11px] text-slate-500 uppercase tracking-wide transition-colors duration-200 hover:text-primary"
            href={item.href}
            key={`divider-${item.label}`}
            onClick={closeMenu}
            {...(isExternal
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
          >
            {item.label}
          </Link>
        );
      }
      return (
        <div
          className="pt-2 pb-1 font-semibold text-[11px] text-slate-500 uppercase tracking-wide"
          key={`divider-${item.label}`}
        >
          {item.label}
        </div>
      );
    }
    if (!item.href) {
      return null;
    }
    const isExternal = EXTERNAL_LINK_REGEX.test(item.href);
    return (
      <Link
        className={getDropdownLinkClass(item.href, pathname)}
        href={item.href}
        key={item.label}
        onClick={closeMenu}
        {...(isExternal
          ? { target: "_blank", rel: "noopener noreferrer" }
          : {})}
      >
        {item.label}
      </Link>
    );
  };

  const renderMobileLink = (link: NavTopLevelLink) => {
    if (link.dropdown) {
      return (
        <>
          <button
            aria-controls={dropdownId("mobile-nav", link.label)}
            aria-expanded={openMobileDropdown === link.label}
            className="flex w-full items-center justify-between py-2 text-left text-text transition-colors duration-200 hover:text-primary"
            onClick={() => toggleMobileDropdown(link.label)}
            type="button"
          >
            <span>{link.label}</span>
            <ChevronDown
              className={`ml-1 h-3 w-3 transition-transform duration-200 ${openMobileDropdown === link.label ? "rotate-180" : ""}`}
            />
          </button>
          <div
            className="ml-2 space-y-1 border-slate-200 border-l pt-1 pb-2 pl-4"
            hidden={openMobileDropdown !== link.label}
            id={dropdownId("mobile-nav", link.label)}
          >
            {link.dropdown.map(renderDropdownItem)}
          </div>
        </>
      );
    }
    if (link.href) {
      return (
        <Link
          className={`${getLinkClass(link.href, pathname, true)} block border-slate-200 border-b py-2`}
          href={link.href}
          onClick={closeMenu}
        >
          {link.label}
        </Link>
      );
    }
    return (
      <span className="block border-slate-200 border-b py-2 text-text">
        {link.label}
      </span>
    );
  };

  return (
    <div className="space-y-1 py-2">
      {navLinks.map((link) => (
        <div key={link.label}>{renderMobileLink(link)}</div>
      ))}
    </div>
  );
};
