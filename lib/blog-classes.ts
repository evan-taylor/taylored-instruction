import { fetchQuery } from "convex/nextjs";
import type { FunctionReturnType } from "convex/server";
import { cacheLife, cacheTag } from "next/cache";
import { api } from "@/convex/_generated/api";
import { COURSE_CATALOG, type CourseKey } from "@/lib/course-catalog";
import { REVNU_CACHE_TAG } from "@/lib/revnu";

const SHOWN = 3;

export type BlogClassSession = FunctionReturnType<
  typeof api.registration.upcomingClasses
>["sessions"][number];

export type BlogSelfPacedCourse = {
  slug: string;
  title: string;
  price: number;
};

export type BlogClasses =
  | {
      status: "loaded";
      sessions: BlogClassSession[];
      selfPaced: BlogSelfPacedCourse[];
    }
  | { status: "unavailable" };

/**
 * The next few public classes for a blog post's course. Errors thrown inside a
 * "use cache" scope fail prerendering even when a caller catches them, so a
 * failed query returns "unavailable" here and the post still renders.
 */
export async function upcomingClassesForPost(
  key: CourseKey
): Promise<BlogClasses> {
  "use cache";
  cacheLife("minutes");
  cacheTag(REVNU_CACHE_TAG);
  const match = COURSE_CATALOG[key];
  try {
    const { courses, sessions } = await fetchQuery(
      api.registration.upcomingClasses,
      {
        slugs: [...match.slugs],
        keywords: [...match.keywords],
        exclude: match.exclude ? [...match.exclude] : undefined,
      }
    );
    return {
      status: "loaded",
      sessions: sessions.slice(0, SHOWN),
      selfPaced: courses
        .filter((c) => c.delivery === "self-paced")
        .map(({ slug, title, price }) => ({ slug, title, price })),
    };
  } catch {
    return { status: "unavailable" };
  }
}
