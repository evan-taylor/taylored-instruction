"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { loginHref } from "@/shared/authRedirect";

const subscribe = () => () => undefined;
const browserSearch = () => window.location.search;
const serverSearch = () => "";

/** The login URL that brings the user back to the current page afterwards. */
export function useLoginHref() {
  const pathname = usePathname();
  const search = useSyncExternalStore(subscribe, browserSearch, serverSearch);
  return loginHref(`${pathname}${search}`);
}
