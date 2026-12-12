"use client";

import {
  IconArrowBoxLeft,
  IconArrowBoxRight,
  IconBook,
  IconCalendarDays,
  IconChevronDownMedium,
  IconClipboard,
  IconCreditCard1,
  IconGraduateCap,
  IconLayoutDashboard,
  IconTicket,
  IconUser,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useRouter } from "next/navigation";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui/menu";
import { isAdminEmail } from "@/lib/admin";
import { workspaceLinks } from "@/lib/workspace-navigation";
import { useHeaderAccount } from "./header-account";

const ICONS: Record<string, typeof IconArrowBoxLeft> = {
  "/admin": IconLayoutDashboard,
  "/admin/sessions": IconCalendarDays,
  "/instructor/sessions": IconClipboard,
  "/instructor/shop": IconCreditCard1,
  "https://docs.tayloredinstruction.com/": IconBook,
  "/registrations": IconTicket,
  "/my-account": IconUser,
  "/alignment": IconGraduateCap,
  "/login": IconArrowBoxRight,
};

function triggerLabel(signedIn: boolean, staff: boolean) {
  if (staff) {
    return "Workspace";
  }
  return signedIn ? "Account" : "Instructors";
}

/** Desktop header menu for the signed-in person's workspace, account, and sign-out. */
export function WorkspaceMenu({ onOpen }: { onOpen?: () => void }) {
  const { signedIn, isInstructor, isAligned, email, signOut } =
    useHeaderAccount();
  const router = useRouter();
  const admin = isAdminEmail(email);
  const links = workspaceLinks(signedIn, isInstructor, admin, isAligned).filter(
    (link) => link.type === "divider" || !link.secondary
  );
  return (
    <Menu
      className="w-64"
      onOpenChange={(open) => {
        if (open) {
          onOpen?.();
        }
      }}
      trigger={
        <button
          className="group flex items-center text-text transition-colors duration-200 hover:text-primary data-[state=open]:text-primary"
          type="button"
        >
          {triggerLabel(
            signedIn,
            signedIn && (isInstructor || admin || isAligned)
          )}
          <IconChevronDownMedium
            aria-hidden="true"
            className="ml-1 transition-transform duration-200 group-data-[state=open]:rotate-180"
            size={12}
          />
        </button>
      }
    >
      {signedIn && email ? <MenuLabel>{email}</MenuLabel> : null}
      {links.map((link, index) => {
        if (link.type === "divider") {
          return index === 0 && !email ? null : (
            <MenuSeparator key={link.label} />
          );
        }
        return (
          <MenuItem
            external={link.href.startsWith("http")}
            href={link.href}
            icon={ICONS[link.href]}
            key={link.href}
          >
            {link.label}
          </MenuItem>
        );
      })}
      {signedIn ? (
        <>
          <MenuSeparator />
          <MenuItem
            icon={IconArrowBoxLeft}
            onSelect={async () => {
              await signOut();
              router.push("/");
            }}
          >
            Sign out
          </MenuItem>
        </>
      ) : null}
    </Menu>
  );
}
