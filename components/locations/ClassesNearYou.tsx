import Link from "next/link";
import type { ReactNode } from "react";
import { ClassPageSection } from "@/components/ClassPageLayout";
import { LOCATIONS, locationPath } from "@/lib/locations";

export const CityLinkList = () => (
  <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
    {LOCATIONS.map((location) => (
      <li key={location.slug}>
        <Link
          className="font-medium text-primary underline-offset-2 hover:underline"
          href={locationPath(location)}
        >
          {location.anchor}
        </Link>
      </li>
    ))}
  </ul>
);

/** The "Classes near you" section on course pages, linking every city page. */
export const ClassesNearYou = ({ children }: { children: ReactNode }) => (
  <ClassPageSection title="Classes near you">
    {children}
    <CityLinkList />
  </ClassPageSection>
);
