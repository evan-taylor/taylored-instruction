import type { CourseKey } from "@/lib/course-catalog";

export type RelatedCourse = {
  name: string;
  href: string;
};

const RULES: { pattern: RegExp; course: RelatedCourse }[] = [
  {
    pattern: /\b(bls|basic life support)\b/,
    course: { name: "AHA BLS certification", href: "/bls" },
  },
  {
    pattern: /\blifeguard/,
    course: { name: "Red Cross Lifeguarding", href: "/lifeguarding" },
  },
  {
    pattern: /(?<!\bcpr )\baeds?\b/,
    course: { name: "AED sales and distribution", href: "/aeds" },
  },
  {
    pattern: /\b(group|corporate|compan(y|ies)|workplace|on ?site)\b/,
    course: { name: "Corporate CPR training", href: "/corporate-training" },
  },
];

const NON_WORD = /[^a-z0-9]+/g;
const LOCAL_CLASS_TOPIC = /\b(bls|basic life support|cpr|first aid)\b/;

const postText = (post: { slug: string; title: string }) =>
  ` ${post.slug} ${post.title} `.toLowerCase().replace(NON_WORD, " ");

export const ALL_CLASSES: RelatedCourse = {
  name: "Upcoming CPR and first aid classes",
  href: "/classes",
};

/** Picks the service page a blog post should send readers to, from its slug and title. */
export const relatedCourseForPost = (post: { slug: string; title: string }) => {
  const text = postText(post);
  return RULES.find((rule) => rule.pattern.test(text))?.course ?? ALL_CLASSES;
};

/** BLS, CPR and first aid posts point readers at the city class pages too. */
export const isLocalClassPost = (post: { slug: string; title: string }) =>
  LOCAL_CLASS_TOPIC.test(postText(post));

export type PostClass = { key: CourseKey; name: string; href: string };

const classFor = (key: CourseKey, name: string): PostClass => ({
  key,
  name,
  href: `/${key}`,
});

/** Most specific first: an instructor post must not fall through to its base course. */
const CLASS_RULES: { pattern: RegExp; course: PostClass }[] = [
  {
    pattern: /\blifeguard(ing)? instructor\b/,
    course: classFor("lifeguarding-instructor", "Lifeguarding Instructor"),
  },
  {
    pattern: /\bwater safety instructor\b/,
    course: classFor("water-safety-instructor", "Water Safety Instructor"),
  },
  {
    pattern: /\b(bls|aha|heartsaver) instructor\b/,
    course: classFor("aha-instructor-training", "AHA Instructor"),
  },
  {
    pattern: /\b(cpr|aed|first aid) instructor\b|\binstructor trainer\b/,
    course: classFor("fa-cpr-aed-instructor", "First Aid/CPR/AED Instructor"),
  },
  {
    pattern: /\b(lifeguard\w*|pool)\b/,
    course: classFor("lifeguarding", "Lifeguarding"),
  },
  {
    pattern:
      /\b(bls|basic life support|acls|emts?|nurs\w*|dental|healthcare|medical (students?|assistants?)|clinics?|physical therapists?|aha|american heart association)\b/,
    course: classFor("bls", "AHA BLS"),
  },
  {
    pattern: /\b(hsi|health (and )?safety institute)\b/,
    course: classFor("hsi-first-aid-cpr-aed", "HSI First Aid, CPR and AED"),
  },
  {
    pattern:
      /\b(cpr|first aid|aeds?|defibrillators?|cardiac|choking|bleeding|breathing|collapsed|bloodborne|osha|emergenc\w*|safety|responders?|oxygen)\b/,
    course: classFor("first-aid-cpr-aed", "First Aid/CPR/AED"),
  },
];

/** The registration course whose next dates a blog post should show, from its slug and title. */
export const classForPost = (post: { slug: string; title: string }) => {
  const text = postText(post);
  return CLASS_RULES.find((rule) => rule.pattern.test(text))?.course ?? null;
};
