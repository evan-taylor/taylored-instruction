import { cacheLife } from "next/cache";
import HsiFirstAidCprAedPageContent from "@/components/HsiFirstAidCprAedPageContent";
import { getFAQSchema, hsiFirstAidFAQs } from "@/lib/faqSchema";
import { withLiveInstances } from "@/lib/registration-seo";
import { buildPageMetadata } from "@/lib/seo";
import {
  generateJSONLD,
  getBreadcrumbSchema,
  getHsiFirstAidCPRAEDCourseSchema,
  getWebPageSchema,
} from "@/lib/structuredData";

const pageTitle = "HSI First Aid, CPR and AED Class (All Ages CPR)";
const pageDescription =
  "HSI First Aid | CPR AED on the 2025 guidelines: adult first aid plus CPR and AED for all ages. Online course, then an in-person skills check. 2-year card.";

export const metadata = buildPageMetadata({
  title: pageTitle,
  description: pageDescription,
  path: "/hsi-first-aid-cpr-aed",
  keywords: [
    "HSI First Aid CPR AED class",
    "HSI CPR certification Vancouver WA",
    "HSI blended first aid CPR AED",
    "adult child infant CPR AED class",
    "2025 guidelines CPR class",
    "workplace first aid certification Clark County",
    "HSI training center Vancouver WA",
  ],
  image: {
    title: "HSI First Aid, CPR and AED",
    eyebrow: "Health & Safety Institute",
  },
});

const HsiFirstAidCprAedPage = async () => {
  "use cache";
  // Live dates and prices are attached to the Course markup below.
  cacheLife("hours");
  const webPageSchema = getWebPageSchema({
    name: pageTitle,
    description: pageDescription,
    path: "/hsi-first-aid-cpr-aed",
  });
  const courseSchema = await withLiveInstances(
    getHsiFirstAidCPRAEDCourseSchema(),
    "hsi-first-aid-cpr-aed"
  );
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "https://tayloredinstruction.com" },
    {
      name: "HSI First Aid, CPR and AED",
      url: "https://tayloredinstruction.com/hsi-first-aid-cpr-aed",
    },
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
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(getFAQSchema(hsiFirstAidFAQs))}
        type="application/ld+json"
      />
      <HsiFirstAidCprAedPageContent />
    </>
  );
};

export default HsiFirstAidCprAedPage;
