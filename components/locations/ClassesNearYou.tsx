import Link from "next/link";
import type { ReactNode } from "react";
import { ClassPageSection } from "@/components/ClassPageLayout";
import { LOCATIONS, locationPath } from "@/lib/locations";

const LINK = "font-medium text-primary underline-offset-2 hover:underline";

const [HOME_CITY] = LOCATIONS;

export const CityLinkList = () => (
  <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
    {LOCATIONS.map((location) => (
      <li key={location.slug}>
        <Link className={LINK} href={locationPath(location)}>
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

/** Points a course page at the Vancouver CPR page, ahead of the page's own detail. */
export const HomeCityCallout = ({
  before,
  after,
}: {
  before: string;
  after: string;
}) => (
  <aside className="rounded-lg border border-primary/20 bg-primary/5 p-5 text-slate-800 leading-relaxed">
    {before}{" "}
    {HOME_CITY ? (
      <Link className={LINK} href={locationPath(HOME_CITY)}>
        {HOME_CITY.anchor}
      </Link>
    ) : null}{" "}
    {after}
  </aside>
);
