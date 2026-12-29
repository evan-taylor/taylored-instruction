"use client";
import { IconPackage } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useQuery } from "convex/react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/** The physical items each paid attendee gets, so instructors know what to bring. */
export function WhatToBring({
  sessionId,
}: {
  sessionId: Id<"registrationSessions">;
}) {
  const data = useQuery(api.inventory.sessionItems, { sessionId });
  if (!data?.totals.length) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <IconPackage aria-hidden="true" className="h-4 w-4 text-slate-500" />
          What to bring
        </CardTitle>
        <CardDescription>
          Physical items paid attendees get in class. Office staff record each
          handoff on the attendee's registration.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="list-none space-y-1.5 p-0 text-sm">
          {data.totals.map((item) => {
            const toBring = item.owed - item.handedOut;
            return (
              <li
                className="flex flex-wrap items-center justify-between gap-2"
                key={item.title}
              >
                <span className="font-medium text-slate-900">{item.title}</span>
                <span className="flex items-center gap-2 text-slate-600 tabular-nums">
                  {toBring} to bring
                  {item.handedOut ? ` · ${item.handedOut} handed out` : ""}
                  {item.short ? (
                    <Badge tone="danger">{item.short} out of stock</Badge>
                  ) : null}
                </span>
                {item.parts?.length ? (
                  <ul className="w-full list-none space-y-1 p-0 pl-4 text-slate-600">
                    {item.parts.map((part) => (
                      <li
                        className="flex flex-wrap items-center justify-between gap-2"
                        key={part.title}
                      >
                        <span>with {part.title}</span>
                        <span className="flex items-center gap-2 tabular-nums">
                          {part.quantity} to bring
                          {part.short ? (
                            <Badge tone="danger">
                              {part.short} out of stock
                            </Badge>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600">
            By attendee
          </summary>
          <ul className="mt-2 list-none divide-y divide-slate-100 p-0">
            {data.attendees.map((attendee) => (
              <li
                className="flex flex-wrap justify-between gap-2 py-1.5"
                key={attendee.seatId}
              >
                <span className="text-slate-900">{attendee.name}</span>
                <span className="text-slate-600">
                  {attendee.items
                    .map(
                      (item) =>
                        `${item.title}${item.handedOut ? " (handed out)" : ""}${item.short ? " (out of stock)" : ""}`
                    )
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </details>
      </CardContent>
    </Card>
  );
}
