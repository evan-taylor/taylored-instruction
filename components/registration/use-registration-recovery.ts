"use client";
import { useMutation } from "convex/react";
import { useCallback, useEffect, useRef } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { email } from "@/shared/registration/domain";

/**
 * Fills the purchaser email from a finish-your-registration link's
 * `#email=` fragment, then drops it from the address bar. Returns the blur
 * handler that tells the server this address started registering, so one
 * follow-up can go out if they leave before paying.
 */
export function useRegistrationRecovery(
  sessionId: Id<"registrationSessions"> | undefined,
  setPurchaser: (update: (current: string) => string) => void
) {
  const started = useMutation(api.registrationRecovery.started);
  const noted = useRef("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const prefill = params.get("email");
    if (!prefill) {
      return;
    }
    setPurchaser((current) => current || prefill);
    params.delete("email");
    const rest = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ""}`
    );
  }, [setPurchaser]);
  return useCallback(
    (purchaser: string, firstName: string) => {
      let address: string;
      try {
        address = email(purchaser);
      } catch {
        return;
      }
      if (!sessionId || noted.current === address) {
        return;
      }
      noted.current = address;
      started({
        sessionId,
        email: address,
        firstName: firstName.trim() || undefined,
      }).catch(() => {
        noted.current = "";
      });
    },
    [sessionId, started]
  );
}
