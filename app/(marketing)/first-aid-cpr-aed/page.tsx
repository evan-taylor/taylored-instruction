import { cacheLife } from "next/cache";
import FirstAidCprAedPageContent from "@/components/FirstAidCprAedPageContent";
import { firstAidFAQs, getFAQSchema } from "@/lib/faqSchema";
import { withLiveInstances } from "@/lib/registration-seo";
import { buildPageMetadata } from "@/lib/seo";
import {
  generateJSONLD,
  getBreadcrumbSchema,
  getFirstAidCPRAEDCourseSchema,
  getWebPageSchema,
} from "@/lib/structuredData";

const pageTitle = "Red Cross First Aid/CPR/AED Certification Course";
const pageDescription =
  "American Red Cross adult and pediatric First Aid, CPR and AED certification, blended or in-person, with a same-day digital certificate valid for 2 years.";

export const metadata = buildPageMetadata({
  title: pageTitle,
  description: pageDescription,
  path: "/first-aid-cpr-aed",
  keywords: [
    "Red Cross First Aid/CPR/AED certification",
    "adult and pediatric CPR AED class",
    "Red Cross CPR certification Clark County",
    "workplace first aid training on-site",
    "blended learning CPR first aid classes",
    "first aid certification San Luis Obispo CA",
    "CPR AED course Portland metro",
    "emergency response certification course",
  ],
  image: {
    title: "First Aid/CPR/AED Certification",
    eyebrow: "American Red Cross",
  },
});

const FirstAidCprAedPage = async () => {
  "use cache";
  // Live dates and prices are attached to the Course markup below.
  cacheLife("hours");
  const webPageSchema = getWebPageSchema({
    name: pageTitle,
    description: pageDescription,
    path: "/first-aid-cpr-aed",
  });

  // Generate structured data
  const courseSchema = await withLiveInstances(
    getFirstAidCPRAEDCourseSchema(),
    "first-aid-cpr-aed"
  );
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "https://tayloredinstruction.com" },
    {
      name: "First Aid/CPR/AED",
      url: "https://tayloredinstruction.com/first-aid-cpr-aed",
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
        dangerouslySetInnerHTML={generateJSONLD(getFAQSchema(firstAidFAQs))}
        type="application/ld+json"
      />
      <FirstAidCprAedPageContent />
    </>
  );
};

export default FirstAidCprAedPage;
