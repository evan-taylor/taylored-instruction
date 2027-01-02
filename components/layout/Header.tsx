"use client";

import {
  IconBarsThree,
  IconChevronDownMedium,
  IconCrossMedium,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useAuthActions } from "@convex-dev/auth/react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isAdminEmail } from "@/lib/admin";
import { PRODUCT_LINKS } from "@/lib/service-links";
import { workspaceLinks } from "@/lib/workspace-navigation";
import { useProfile } from "../../hooks/useProfile";
import { ConvexHeaderAccount } from "./header-account";
import { MobileMenuPanel } from "./mobile-menu";
import { WorkspaceMenu } from "./workspace-menu";

const EXTERNAL_LINK_REGEX = /^https?:\/\//;
const REGISTER_URL = "/classes";
const REGISTER_EXTERNAL = EXTERNAL_LINK_REGEX.test(REGISTER_URL);

// --- Type Definitions ---
type NavLinkItem = {
  label: string;
  href: string;
  indent?: boolean;
  type?: undefined; // Ensure type compatibility with Divider
  requiresInstructor?: boolean; // Added for conditional display
  hideWhenLoggedIn?: boolean;
  hideWhenLoggedOut?: boolean;
};

type NavDivider = {
  label: string;
  type: "divider";
  href?: string; // Optional href for clickable dividers
  indent?: undefined;
  requiresInstructor?: undefined; // Added
};

type DropdownItem = NavLinkItem | NavDivider;

type NavTopLevelLink = {
  label: string;
  dropdown?: DropdownItem[]; // Optional dropdown
  href?: string; // Optional direct href if no dropdown
  hideWhenLoggedIn?: boolean; // Added
  hideWhenLoggedOut?: boolean; // Added
  requiresInstructor?: boolean; // Added for top-level links if needed
};

// Helper function for active link class
const getLinkClass = (href: string, pathname: string, isMobile = false) => {
  const baseClass = isMobile
    ? "block py-1"
    : "flex items-center text-text hover:text-primary transition-colors duration-200";
  const activeClass = isMobile
    ? "text-primary font-semibold"
    : "text-primary font-semibold";
  // More robust active check for nested paths might be needed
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

// --- Navigation Links Data --- (Will be dynamically generated)

// Function to generate nav links based on auth state
const generateNavLinks = (
  isLoggedIn: boolean,
  isInstructor: boolean,
  isAdmin: boolean,
  isAligned: boolean
): NavTopLevelLink[] => [
  {
    label: "About us",
    dropdown: [
      { label: "About Taylored Instruction", href: "/about" },
      { label: "Contact us", href: "/contact" },
    ],
  },
  {
    label: "Classes",
    dropdown: [
      {
        label: "Register for classes",
        href: "/classes",
      },
      {
        type: "divider",
        label: "American Heart Association courses",
      },
      { label: "BLS", href: "/bls", indent: true },
      { label: "Heartsaver", href: "/heartsaver", indent: true },
      {
        label: "Instructor training",
        href: "/aha-instructor-training",
        indent: true,
      },
      {
        type: "divider",
        label: "American Red Cross courses",
      },
      {
        label: "Adult and Pediatric First Aid/CPR/AED",
        href: "/first-aid-cpr-aed",
        indent: true,
      },
      { label: "Lifeguarding", href: "/lifeguarding", indent: true },
      {
        label: "Lifeguarding instructor",
        href: "/lifeguarding-instructor",
        indent: true,
      },
      {
        label: "Water Safety Instructor",
        href: "/water-safety-instructor",
        indent: true,
      },
      {
        label: "First Aid/CPR/AED instructor",
        href: "/fa-cpr-aed-instructor",
        indent: true,
      },
      {
        type: "divider",
        label: "HSI courses",
      },
      {
        label: "First Aid, CPR and AED",
        href: "/hsi-first-aid-cpr-aed",
        indent: true,
      },
    ],
  },
  {
    label: "Products",
    dropdown: PRODUCT_LINKS,
  },
  {
    label:
      isLoggedIn && (isInstructor || isAdmin || isAligned)
        ? "Workspace"
        : "Instructors",
    dropdown: workspaceLinks(isLoggedIn, isInstructor, isAdmin, isAligned),
  },
];

export const Header = () => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [activeDesktopDropdown, setActiveDesktopDropdown] = useState<
    string | null
  >(null);
  const headerRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const _pathname = usePathname() ?? ""; // Provide default empty string if null

  // --- Authentication State ---
  const { session, isInstructor, isAligned, email } = useProfile();
  const { signOut } = useAuthActions();
  const router = useRouter();

  const isLoggedIn = !!session;

  const handleLogout = async () => {
    setActiveDesktopDropdown(null);
    closeMobileMenu();
    try {
      await signOut();
      router.push("/");
    } catch {
      // Handle unexpected errors
    }
  };

  // Generate nav links based on current auth state
  const currentNavLinks = generateNavLinks(
    isLoggedIn,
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

  // After a deploy, a refresh reloads the page and would clear a form.
  useEffect(() => {
    let typedPath = "";
    const onInput = () => {
      typedPath = window.location.pathname;
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted && typedPath !== window.location.pathname) {
        router.refresh();
      }
    };
    document.addEventListener("input", onInput);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("input", onInput);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [router]);

  const toggleDesktopDropdown = (dropdown: string) => {
    setActiveDesktopDropdown(
      activeDesktopDropdown === dropdown ? null : dropdown
    );
  };

  const closeMobileMenu = () => setIsMenuOpen(false);

  // Filter links for rendering based on auth status
  const filterLinks = (links: NavTopLevelLink[]) => {
    return links.filter((link) => {
      if (isLoggedIn && link.hideWhenLoggedIn) {
        return false;
      }
      if (!isLoggedIn && link.hideWhenLoggedOut) {
        return false;
      }
      // Add instructor check for top level
      if (link.requiresInstructor && !isInstructor) {
        return false;
      }
      return true;
    });
  };

  const visibleNavLinks = filterLinks(currentNavLinks);

  return (
    <header
      className="sticky top-0 z-50 flex max-h-dvh flex-col border-slate-200 border-b bg-background/95 shadow-xs backdrop-blur-sm"
      ref={headerRef}
    >
      <div className="container shrink-0 py-3">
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
              isInstructor={isInstructor}
              isLoggedIn={isLoggedIn}
              navLinks={visibleNavLinks.slice(0, -1)}
              toggleDropdown={toggleDesktopDropdown}
            />
            <ConvexHeaderAccount>
              <WorkspaceMenu onOpen={() => setActiveDesktopDropdown(null)} />
            </ConvexHeaderAccount>

            {/* Cart, Search, Register */}
            <div className="ml-4 flex items-center space-x-4">
              {/* Search button REMOVED */}
              {/* <button className="text-text-light hover:text-primary transition-colors duration-200" aria-label="Search">
                <Search size={18} />
              </button> */}
              {/* Cart link REMOVED */}
              {/* <Link href="/cart" className="text-text-light hover:text-primary transition-colors duration-200" aria-label="Cart">
                <ShoppingCart size={20} />
              </Link> */}
              <Link
                className="btn btn-primary px-4 py-2 text-sm"
                data-visitors-event="Register Now Click"
                data-visitors-source="header"
                href={REGISTER_URL}
                rel={REGISTER_EXTERNAL ? "noopener noreferrer" : undefined}
                target={REGISTER_EXTERNAL ? "_blank" : undefined}
              >
                Register now
              </Link>
            </div>
          </nav>

          {/* Mobile Menu Button */}
          <button
            aria-controls="mobile-menu"
            aria-expanded={isMenuOpen}
            aria-label={isMenuOpen ? "Close menu" : "Open menu"}
            className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-md text-text-light transition-colors hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary lg:hidden"
            onClick={() => setIsMenuOpen(!isMenuOpen)}
            ref={menuButtonRef}
            type="button"
          >
            {isMenuOpen ? (
              <IconCrossMedium size={24} />
            ) : (
              <IconBarsThree size={24} />
            )}
          </button>
        </div>
      </div>

      {/* Mobile Menu */}
      <MobileMenuPanel
        onClose={closeMobileMenu}
        open={isMenuOpen}
        toggleRef={menuButtonRef}
        trapRef={headerRef}
      >
        <MobileNavMenu
          closeMenu={closeMobileMenu}
          isInstructor={isInstructor}
          isLoggedIn={isLoggedIn}
          navLinks={visibleNavLinks}
        />
        <div className="mt-6 flex flex-col items-center space-y-4">
          {/* Mobile Search & Cart - REMOVED */}
          {/* <button className="flex items-center space-x-2 text-text hover:text-primary" aria-label="Search">
              <Search size={18} /> <span>Search</span>
            </button> */}
          {/* <Link href="/cart" className="flex items-center space-x-2 text-text hover:text-primary" onClick={closeMobileMenu}>
              <ShoppingCart size={20} /> <span>Cart</span>
            </Link> */}
          <Link
            className="btn btn-primary w-full text-center"
            data-visitors-event="Register Now Click"
            data-visitors-source="mobile_header"
            href={REGISTER_URL}
            onClick={closeMobileMenu}
            rel={REGISTER_EXTERNAL ? "noopener noreferrer" : undefined}
            target={REGISTER_EXTERNAL ? "_blank" : undefined}
          >
            Register now
          </Link>
          {isLoggedIn ? (
            <button
              className="min-h-11 w-full rounded-md font-medium text-text-light transition-colors hover:text-primary"
              onClick={handleLogout}
              type="button"
            >
              Sign out
            </button>
          ) : null}
        </div>
      </MobileMenuPanel>
    </header>
  );
};

// Desktop Navigation Menu
const NavMenu = ({
  navLinks,
  activeDropdown,
  toggleDropdown,
  isLoggedIn,
  isInstructor,
}: {
  navLinks: NavTopLevelLink[];
  activeDropdown: string | null;
  toggleDropdown: (dropdown: string) => void;
  isLoggedIn: boolean;
  isInstructor: boolean;
}) => {
  const pathname = usePathname() ?? "";

  const filterDropdownItems = (items: DropdownItem[]) =>
    items.filter((item) => {
      if (item.requiresInstructor && !isInstructor) {
        return false;
      }
      if (item.type === "divider") {
        return true;
      }
      if (isLoggedIn && item.hideWhenLoggedIn) {
        return false;
      }
      if (!isLoggedIn && item.hideWhenLoggedOut) {
        return false;
      }
      return true;
    });

  const renderDivider = (item: NavDivider, onItemClick: () => void) => {
    if (!item.href) {
      return (
        <div
          className="px-4 pt-2 pb-1 font-semibold text-[11px] text-slate-500 uppercase tracking-wide"
          key={`divider-${item.label}`}
        >
          {item.label}
        </div>
      );
    }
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
  };

  const renderDropdownItem = (
    item: DropdownItem,
    onItemClick: () => void
  ): React.ReactNode => {
    if (item.type === "divider") {
      return renderDivider(item, onItemClick);
    }
    if (!item.href || item.label.toLowerCase() === "logout") {
      return null;
    }
    const isExternal = EXTERNAL_LINK_REGEX.test(item.href);
    const indentClass = item.indent ? " pl-8" : "";
    const linkProps = isExternal
      ? { target: "_blank" as const, rel: "noopener noreferrer" }
      : {};
    return (
      <Link
        className={`${getDropdownLinkClass(item.href, pathname)}${indentClass}`}
        href={item.href}
        key={item.label}
        onClick={onItemClick}
        {...linkProps}
      >
        {item.label}
      </Link>
    );
  };

  const renderNavLink = (link: NavTopLevelLink) => {
    if (link.dropdown) {
      return (
        <button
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
          <IconChevronDownMedium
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
      {navLinks.map((link) => {
        if (link.label.toLowerCase() === "logout") {
          return null;
        }

        return (
          <div className="relative" key={link.label}>
            {renderNavLink(link)}

            {activeDropdown === link.label && link.dropdown && (
              <div className="absolute left-0 z-20 mt-2 w-56 origin-top-left rounded-md bg-white py-1 shadow-lg ring-1 ring-black/5 focus:outline-hidden">
                {filterDropdownItems(link.dropdown).map((item) =>
                  renderDropdownItem(item, () => toggleDropdown(link.label))
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};

// Mobile Navigation Menu
const MobileNavMenu = ({
  navLinks,
  closeMenu,
  isLoggedIn,
  isInstructor,
}: {
  navLinks: NavTopLevelLink[];
  closeMenu: () => void;
  isLoggedIn: boolean;
  isInstructor: boolean;
}) => {
  const pathname = usePathname() ?? "";
  const [openMobileDropdown, setOpenMobileDropdown] = useState<string | null>(
    null
  );

  const toggleMobileDropdown = (dropdown: string) => {
    setOpenMobileDropdown(openMobileDropdown === dropdown ? null : dropdown);
  };

  const filterDropdownItems = (items: DropdownItem[]) =>
    items.filter((item) => {
      if (item.requiresInstructor && !isInstructor) {
        return false;
      }
      if (item.type === "divider") {
        return true;
      }
      if (isLoggedIn && item.hideWhenLoggedIn) {
        return false;
      }
      if (!isLoggedIn && item.hideWhenLoggedOut) {
        return false;
      }
      return true;
    });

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
    if (item.label.toLowerCase() === "logout") {
      return null;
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
            aria-expanded={openMobileDropdown === link.label}
            className="flex w-full items-center justify-between py-2 text-left text-text transition-colors duration-200 hover:text-primary"
            onClick={() => toggleMobileDropdown(link.label)}
            type="button"
          >
            <span>{link.label}</span>
            <IconChevronDownMedium
              className={`ml-1 h-3 w-3 transition-transform duration-200 ${openMobileDropdown === link.label ? "rotate-180" : ""}`}
            />
          </button>
          {openMobileDropdown === link.label && (
            <div className="ml-2 space-y-1 border-slate-200 border-l pt-1 pb-2 pl-4">
              {filterDropdownItems(link.dropdown).map(renderDropdownItem)}
            </div>
          )}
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
      {navLinks.map((link) => {
        if (link.label.toLowerCase() === "logout") {
          return null;
        }

        return <div key={link.label}>{renderMobileLink(link)}</div>;
      })}
    </div>
  );
};
