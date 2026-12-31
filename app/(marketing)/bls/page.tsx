import { cacheLife } from "next/cache";
import BlsPageContent from "@/components/BlsPageContent";
import { blsFAQs, getFAQSchema } from "@/lib/faqSchema";
import { withLiveInstances } from "@/lib/registration-seo";
import { buildPageMetadata } from "@/lib/seo";
import {
  generateJSONLD,
  getBLSCourseSchema,
  getBreadcrumbSchema,
  getRedCrossBLSCourseSchema,
  getWebPageSchema,
} from "@/lib/structuredData";

const pageTitle = "AHA BLS Classes for Healthcare Providers, Vancouver WA";
const pageDescription =
  "American Heart Association BLS Provider certification for nurses, dental teams, EMTs and students, in person or as HeartCode BLS. Red Cross BLS too.";

export const metadata = buildPageMetadata({
  title: pageTitle,
  description: pageDescription,
  path: "/bls",
  image: {
    title: "AHA BLS Certification Course",
    eyebrow: "American Heart Association",
  },
  keywords: [
    "AHA BLS provider course Vancouver WA",
    "BLS renewal for healthcare providers",
    "HeartCode BLS skills session Vancouver",
    "BLS classes Clark County WA",
    "healthcare CPR certification Portland metro",
    "BLS certification San Luis Obispo CA",
    "BLS course for nurses EMTs",
    "same-day AHA BLS eCard",
    "Red Cross BLS class Vancouver WA",
    "Red Cross basic life support certification",
  ],
});

export default async function BlsPage() {
  "use cache";
  // Live dates and prices are attached to the Course markup below.
  cacheLife("hours");
  const webPageSchema = getWebPageSchema({
    name: pageTitle,
    description: pageDescription,
    path: "/bls",
  });

  const [courseSchema, redCrossCourseSchema] = await Promise.all([
    withLiveInstances(getBLSCourseSchema(), "bls"),
    withLiveInstances(getRedCrossBLSCourseSchema(), "basic-life-support"),
  ]);
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "https://tayloredinstruction.com" },
    { name: "BLS Certification", url: "https://tayloredinstruction.com/bls" },
  ]);

  return (
    <>
      <script
        dangerouslySetInnerHTML={generateJSONLD(webPageSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(courseSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(redCrossCourseSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(getFAQSchema(blsFAQs))}
        type="application/ld+json"
      />
      <BlsPageContent />
    </>
  );
}
