import { cacheLife } from "next/cache";
import Image from "next/image";
import { Button } from "@/components/ui/Button";
import { buildPageMetadata } from "@/lib/seo";
import { SHOP_AEDS_HREF } from "@/lib/service-links";
import {
  generateJSONLD,
  getAedProductSchema,
  getBreadcrumbSchema,
  getServiceSchema,
  getWebPageSchema,
} from "@/lib/structuredData";

const pageTitle = "AED Sales & Support in Vancouver WA | Taylored Instruction";
const pageDescription =
  "Buy AEDs in Vancouver WA and San Luis Obispo CA with product guidance, training integration, and implementation support.";

export const metadata = buildPageMetadata({
  title: pageTitle,
  description: pageDescription,
  path: "/aeds",
  keywords: [
    "AED distributor Vancouver WA",
    "buy AED for business",
    "workplace AED sales and support",
    "AED for schools and churches",
    "ZOLL AED distributor Clark County",
    "Cardiac Science AED sales",
    "AED sales San Luis Obispo CA",
    "AED implementation and training",
  ],
  image: {
    title: "AED Sales & Distribution",
    eyebrow: "AED sales & support",
  },
});

export default async function AedPage() {
  "use cache";
  cacheLife("days");
  const webPageSchema = getWebPageSchema({
    name: pageTitle,
    description: pageDescription,
    path: "/aeds",
  });
  const aedServiceSchema = getServiceSchema({
    name: "AED Sales and Distribution",
    description:
      "Consultative AED product selection, purchasing support, and implementation guidance for organizations.",
    path: "/aeds",
    serviceType: "Medical Device Sales and Support",
    areaServed: [
      "Clark County, WA",
      "Portland Metro, OR",
      "San Luis Obispo County, CA",
    ],
    audienceType:
      "Businesses, Schools, Facilities, and Community Organizations",
  });
  const productSchema = getAedProductSchema();
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "https://tayloredinstruction.com" },
    { name: "AED Sales", url: "https://tayloredinstruction.com/aeds" },
  ]);

  return (
    <>
      <script
        dangerouslySetInnerHTML={generateJSONLD(webPageSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(aedServiceSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(productSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbSchema)}
        type="application/ld+json"
      />
      {/* Hero Section with Background Image (matching contact page style) */}
      <section className="relative flex min-h-[400px] items-center justify-center md:min-h-[500px]">
        <div className="absolute inset-0 h-full w-full overflow-hidden">
          <Image
            alt="Lifesaving equipment" // Using same image as contact page
            className="brightness-[0.85]"
            fill
            priority
            sizes="100vw"
            src="/life-buoy-1.jpeg"
            style={{ objectFit: "cover", objectPosition: "center" }}
          />
        </div>
        <div className="absolute inset-0 z-10 bg-linear-to-r from-black/70 to-black/50" />
        <div className="container relative z-20 mx-auto px-6 py-20 text-center">
          <div className="mx-auto max-w-4xl">
            <h1 className="mb-6 font-bold text-4xl text-white md:text-5xl">
              AED sales and distribution
            </h1>
            <p className="mx-auto max-w-3xl text-lg text-white/90 leading-relaxed md:text-xl">
              Equip your organization with life-saving AEDs. Taylored
              Instruction is your authorized local distributor for leading
              brands.
            </p>
          </div>
        </div>
      </section>

      {/* Main Content Section */}
      <section className="bg-background py-16">
        <div className="container mx-auto max-w-4xl px-4">
          <h2 className="mb-6 text-center font-semibold text-2xl text-text md:text-3xl">
            Why buy your AED from Taylored Instruction?
          </h2>

          <div className="mb-12 grid items-center gap-8 md:grid-cols-2">
            <div>
              <ul className="list-inside list-disc space-y-3 text-lg text-text-light">
                <li>
                  <span className="font-semibold text-text">
                    Expert guidance:
                  </span>{" "}
                  We help you select the right AED model for your specific
                  environment and needs.
                </li>
                <li>
                  <span className="font-semibold text-text">
                    Trusted brands:
                  </span>{" "}
                  Access to reliable and user-friendly AEDs from industry
                  leaders.
                </li>
                <li>
                  <span className="font-semibold text-text">
                    Competitive pricing:
                  </span>{" "}
                  Get affordable pricing on devices and accessories.
                </li>
                <li>
                  <span className="font-semibold text-text">
                    Comprehensive support:
                  </span>{" "}
                  We offer setup assistance and can integrate AED training with
                  our existing CPR and First Aid courses.
                </li>
                <li>
                  <span className="font-semibold text-text">
                    Regulatory compliance:
                  </span>{" "}
                  Ensure your organization meets local and state requirements
                  for AED placement and maintenance.
                </li>
              </ul>
            </div>
            <div className="flex justify-center">
              <Image
                alt="ZOLL AED Device"
                className="h-auto max-w-full rounded-lg"
                height={400}
                src="/Zoll-AED-Image.png"
                width={400}
              />
            </div>
          </div>

          <h2 className="mb-8 text-center font-semibold text-2xl text-text md:text-3xl">
            Ready to add an AED?
          </h2>
          <p className="mx-auto mb-8 max-w-3xl text-center text-lg text-text-light">
            Investing in an AED is a critical step towards protecting your
            employees, customers, or community members. Sudden Cardiac Arrest
            can happen anywhere, and having an AED readily available can
            significantly increase survival chances.
          </p>

          {/* Call to Action Section */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-8 text-center">
            <h3 className="mb-4 font-semibold text-text text-xl md:text-2xl">
              Get a quote or place an order
            </h3>
            <p className="mb-6 text-text-light">
              Our team is ready to assist you with product selection, pricing,
              and any questions you may have. Contact us to discuss your AED
              needs.
            </p>
            <div className="flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Button href="/contact" size="lg" variant="primary">
                Contact us about AEDs
              </Button>
              <Button href={SHOP_AEDS_HREF} size="lg" variant="outline">
                Shop AEDs online
              </Button>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
