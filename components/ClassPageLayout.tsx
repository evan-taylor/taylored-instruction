import {
  IconArrowUpRight,
  IconFileText,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { UpcomingClasses } from "@/components/registration/upcoming-classes";
import { Button } from "@/components/ui/Button";
import { COURSE_CATALOG, type CourseKey } from "@/lib/course-catalog";

type HeroImage = {
  alt: string;
  position?: string;
  src: string;
};

type ResourceLink = {
  href: string;
  label: string;
};

type SecondaryAction = {
  href: string;
  label: string;
  variant?: "secondary" | "outline";
};

type ClassPageLayoutProps = {
  badgeLabel?: string;
  children: ReactNode;
  /** Which registration course templates this page is about. */
  course: CourseKey;
  courseName: string;
  image: HeroImage;
  resources?: ResourceLink[];
  secondaryActions?: SecondaryAction[];
  subtitle?: string;
  title: string;
};

type ClassPageSectionProps = {
  children: ReactNode;
  title: string;
};

export function ClassPageSection({ children, title }: ClassPageSectionProps) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs md:p-8">
      <h2 className="mb-4 font-bold text-2xl text-slate-950">{title}</h2>
      <div className="space-y-4 text-slate-700 leading-relaxed">{children}</div>
    </section>
  );
}

export default function ClassPageLayout({
  badgeLabel = "Certification course",
  children,
  course,
  courseName,
  image,
  resources = [],
  secondaryActions = [],
  subtitle,
  title,
}: ClassPageLayoutProps) {
  return (
    <div className="bg-white">
      <section className="relative flex min-h-[430px] items-end overflow-hidden md:min-h-[500px]">
        <Image
          alt={image.alt}
          className="brightness-[0.72]"
          fetchPriority="high"
          fill
          preload
          sizes="100vw"
          src={image.src}
          style={{
            objectFit: "cover",
            objectPosition: image.position ?? "center",
          }}
        />
        <div className="absolute inset-0 bg-linear-to-t from-black/80 via-black/45 to-black/20" />
        <div className="container relative z-10 mx-auto max-w-6xl px-4 pt-20 pb-24 sm:px-6 lg:px-8">
          <div className="max-w-4xl">
            <p className="mb-4 font-semibold text-sm text-white/80 uppercase tracking-[0.18em]">
              {badgeLabel}
            </p>
            <h1 className="mb-0 max-w-4xl text-balance font-bold text-4xl text-white leading-tight md:text-6xl">
              {title}
            </h1>
            {subtitle ? (
              <p className="mt-5 max-w-3xl text-lg text-white/90 leading-8">
                {subtitle}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="relative z-20 mx-auto -mt-14 max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-md md:p-6">
          <div className="grid gap-5 lg:grid-cols-[1fr_auto] lg:items-start">
            <div>
              <h2 className="mb-1 font-bold text-slate-950 text-xl">
                Upcoming {courseName} classes
              </h2>
              <p className="mb-0 text-slate-600">
                Every date, location, and the full price before you register. No
                account needed.
              </p>
            </div>
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center lg:justify-end">
              <Button
                className="h-12 w-full whitespace-nowrap px-5 py-0 text-base sm:w-auto"
                href="/classes"
                size="lg"
                variant="outline"
              >
                Browse all classes
              </Button>
              {secondaryActions.map((action) => (
                <Button
                  className="h-12 w-full whitespace-nowrap px-5 py-0 text-base sm:w-auto"
                  href={action.href}
                  key={action.label}
                  rel={
                    action.href.startsWith("http")
                      ? "noopener noreferrer"
                      : undefined
                  }
                  size="lg"
                  target={action.href.startsWith("http") ? "_blank" : undefined}
                  variant={action.variant ?? "secondary"}
                >
                  {action.label}
                  {action.href.startsWith("http") ? (
                    <IconArrowUpRight
                      aria-hidden="true"
                      className="ml-2 size-4"
                    />
                  ) : null}
                </Button>
              ))}
            </div>
          </div>

          <div className="mt-5 border-slate-200 border-t pt-5">
            <UpcomingClasses
              courseName={courseName}
              match={COURSE_CATALOG[course]}
            />
          </div>

          {resources.length > 0 ? (
            <div className="mt-5 flex flex-col gap-3 border-slate-200 border-t pt-5 sm:flex-row sm:flex-wrap">
              {resources.map((resource) => (
                <Link
                  className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 font-medium text-slate-700 text-sm transition-colors hover:bg-slate-50"
                  href={resource.href}
                  key={resource.label}
                >
                  <IconFileText aria-hidden="true" className="mr-2 size-4" />
                  {resource.label}
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </section>

      <main className="mx-auto max-w-4xl px-4 py-14 sm:px-6 sm:py-16 lg:px-8">
        <div className="space-y-8">{children}</div>
      </main>
    </div>
  );
}
