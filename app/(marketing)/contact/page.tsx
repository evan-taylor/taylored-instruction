import {
  IconClock,
  IconEmail1,
  IconMapPin,
  IconTelephone,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { cacheLife } from "next/cache";
import Image from "next/image";
import Link from "next/link";
import { ContactForm } from "@/components/ContactForm"; // Placeholder for the form component
import { BUSINESS, formatBusinessAddress } from "@/lib/business";
import { buildPageMetadata } from "@/lib/seo";
import {
  generateJSONLD,
  getBreadcrumbSchema,
  getContactPageSchema,
  getLocalBusinessSchema,
  getServiceSchema,
} from "@/lib/structuredData";

const pageTitle =
  "Contact Us | Vancouver WA CPR Classes | Taylored Instruction";
const pageDescription = `Contact Taylored Instruction for CPR, BLS, First Aid, Lifeguard, and AED training in Vancouver WA and San Luis Obispo CA. Call ${BUSINESS.phone.display}.`;

// --- Page Metadata ---
export const metadata = buildPageMetadata({
  title: pageTitle,
  description: pageDescription,
  path: "/contact",
  keywords: [
    "contact CPR instructor Vancouver WA",
    "CPR class scheduling Vancouver WA",
    "BLS training contact Clark County WA",
    "first aid course registration support",
    "lifeguard training contact San Luis Obispo CA",
    "corporate CPR training quote",
    "AED consultation contact",
    "call Taylored Instruction",
  ],
  image: {
    title: "Contact Taylored Instruction",
    eyebrow: "Get in touch",
  },
});

// --- Page Component ---
export default async function ContactPage() {
  "use cache";
  cacheLife("days");
  const contactPageSchema = {
    ...getContactPageSchema(),
    name: pageTitle,
    description: pageDescription,
  };
  const contactServiceSchema = getServiceSchema({
    name: "CPR and Safety Training Consultation",
    description:
      "Course consultation, scheduling support, and custom training quotes for CPR, BLS, First Aid, Lifeguarding, and AED programs.",
    path: "/contact",
    serviceType: "Training Consultation",
    areaServed: [
      "Clark County, WA",
      "Portland Metro, OR",
      "San Luis Obispo County, CA",
    ],
  });
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "https://tayloredinstruction.com" },
    { name: "Contact", url: "https://tayloredinstruction.com/contact" },
  ]);

  return (
    <>
      <script
        dangerouslySetInnerHTML={generateJSONLD(contactPageSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(contactServiceSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(getLocalBusinessSchema())}
        type="application/ld+json"
      />
      {/* Hero Section with Background Image */}
      <section className="relative flex min-h-[400px] items-center justify-center md:min-h-[500px]">
        <div className="absolute inset-0 h-full w-full overflow-hidden">
          <Image
            alt="Lifesaving equipment"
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
              Contact us
            </h1>
            <p className="mx-auto max-w-3xl text-lg text-white/90 leading-relaxed md:text-xl">
              Have a question, or want to learn more? We&apos;re here to help!
            </p>
          </div>
        </div>
      </section>

      {/* Main Content Section */}
      <section className="bg-background py-16">
        <div className="container mx-auto max-w-6xl px-4">
          <div className="grid grid-cols-1 gap-12 md:grid-cols-3">
            {/* Form Column (2/3 width on desktop) */}
            <div className="md:col-span-2">
              <h2 className="mb-6 font-semibold text-3xl text-text">
                Send us a message
              </h2>
              {/* Contact Form Component will go here */}
              <ContactForm />
            </div>

            {/* Contact Info Column (1/3 width on desktop) */}
            <div className="md:col-span-1">
              <h2 className="mb-6 text-center font-semibold text-3xl text-text">
                Contact information
              </h2>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center">
                <div className="relative mx-auto mb-4 h-36 w-36 overflow-hidden rounded-full border-4 border-primary">
                  <Image
                    alt="Headshot of Evan Taylor, owner" // Assuming same headshot as About page
                    layout="fill"
                    objectFit="cover"
                    src="/headshot.png"
                  />
                </div>
                <h3 className="mb-1 font-semibold text-text text-xl">
                  Evan Taylor
                </h3>
                <p className="mb-4 text-text-light">
                  {BUSINESS.founder.jobTitle}
                </p>

                <div className="space-y-3 text-left text-text-light">
                  <p className="flex items-center justify-center">
                    <IconTelephone className="mr-2 text-primary" />
                    <a
                      className="hover:text-primary"
                      href={BUSINESS.phone.href}
                    >
                      {BUSINESS.phone.display}
                    </a>
                  </p>
                  <p className="flex items-center justify-center">
                    <IconEmail1 className="mr-2 text-primary" />
                    <a
                      className="break-all hover:text-primary"
                      href={`mailto:${BUSINESS.email}`}
                    >
                      {BUSINESS.email}
                    </a>
                  </p>
                  <p className="flex items-center justify-center">
                    <IconMapPin className="mr-2 shrink-0 text-primary" />
                    <a
                      className="hover:text-primary"
                      href={BUSINESS.googleBusinessProfileUrl}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {formatBusinessAddress()}
                    </a>
                  </p>
                  <p className="flex items-center justify-center">
                    <IconClock className="mr-2 shrink-0 text-primary" />
                    {BUSINESS.hours.display}
                  </p>
                </div>

                <p className="mt-6 text-sm text-text-light">
                  For class registration, please visit our registration portal:
                </p>
                <Link
                  className="mt-2 inline-block font-medium text-primary hover:underline"
                  href="/classes"
                >
                  Register for classes
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
