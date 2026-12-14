"use client";

import { useConvexAuth } from "convex/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { SignInForm } from "@/components/auth/sign-in-form";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { REDIRECT_PARAM, signedInDestination } from "@/shared/authRedirect";

export default function LoginPage() {
  const { isAuthenticated } = useConvexAuth();
  const router = useRouter();
  const destination = signedInDestination(
    useSearchParams().get(REDIRECT_PARAM)
  );

  useEffect(() => {
    if (isAuthenticated) {
      router.replace(destination);
      router.refresh();
    }
  }, [destination, isAuthenticated, router]);

  return (
    <div className="bg-slate-50">
      <div className="mx-auto flex min-h-[60svh] max-w-md items-center px-4 py-12 sm:px-6 lg:py-16">
        <Card className="w-full">
          <CardHeader>
            <div>
              <h1 className="font-bold text-slate-900 text-xl leading-tight lg:text-2xl">
                Sign in
              </h1>
              <CardDescription>
                Students, instructors, and staff all sign in here. Use the email
                you registered with and we’ll send a one-time code. No password
                needed.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <SignInForm redirectTo={destination} />
            <p className="text-center text-slate-500 text-xs">
              Registered for a class? Your registrations, materials, and joining
              details are waiting after you sign in. Invited instructors accept
              their invitation from the account page.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
