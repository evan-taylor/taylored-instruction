import { cacheLife } from "next/cache";
import { BUSINESS } from "@/lib/business";
import { buildPageMetadata } from "@/lib/seo";
import {
  generateJSONLD,
  getBreadcrumbSchema,
  getWebPageSchema,
} from "@/lib/structuredData";

const pageTitle = "Privacy Policy | Taylored Instruction";
const pageDescription =
  "Learn how Taylored Instruction collects, uses, and safeguards your personal information.";

export const metadata = buildPageMetadata({
  title: pageTitle,
  description: pageDescription,
  path: "/privacy-policy",
  keywords: [
    "Taylored Instruction privacy policy",
    "CPR training company privacy policy",
    "SMS privacy policy Taylored Instruction",
    "student data privacy policy",
  ],
  image: { title: "Privacy Policy" },
});

export default async function PrivacyPolicyPage() {
  "use cache";
  cacheLife("days");
  const webPageSchema = getWebPageSchema({
    name: pageTitle,
    description: pageDescription,
    path: "/privacy-policy",
  });
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "https://tayloredinstruction.com" },
    {
      name: "Privacy Policy",
      url: "https://tayloredinstruction.com/privacy-policy",
    },
  ]);

  return (
    <>
      <script
        dangerouslySetInnerHTML={generateJSONLD(webPageSchema)}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbSchema)}
        type="application/ld+json"
      />
      {/* Hero/Title Section */}
      <section className="relative py-16 md:py-24">
        <div className="container relative mx-auto px-4 text-center">
          <h1 className="mb-4 font-bold text-3xl text-text md:text-4xl">
            Privacy policy
          </h1>
        </div>
      </section>

      {/* Main Content Section */}
      <section className="bg-background pb-16">
        {" "}
        {/* Removed py-16 to avoid double padding with hero */}
        <div className="container mx-auto max-w-4xl px-4">
          <h2 className="mb-6 font-semibold text-2xl text-text">
            1. Introduction
          </h2>
          <p>
            At Taylored Instruction, we are committed to protecting your
            privacy. This Privacy Policy explains how we collect, use, and
            safeguard your information when you visit our website, opt-in for
            SMS notifications, or use our services.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            2. Information we collect
          </h2>
          <h3 className="mb-3 font-semibold text-text text-xl">
            Personal information
          </h3>
          <p>
            We collect personal information you provide to us directly or
            through account creation, such as:
          </p>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>Name (if provided)</li>
            <li>Email address (required for account creation and login)</li>
            <li>
              Phone number (if provided for SMS notifications or other services)
            </li>
            <li>
              User account credentials (managed securely via our authentication
              provider, Supabase)
            </li>
            <li>
              Profile information, such as instructor status (managed within
              your account)
            </li>
            <li>
              Any other information you voluntarily submit through our website
              or during interactions with our services
            </li>
          </ul>

          <h3 className="mt-4 mb-3 font-semibold text-text text-xl">
            Automatically collected information
          </h3>
          <p>
            We may automatically collect certain information about your device
            and browsing activity, including:
          </p>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>IP address</li>
            <li>Browser type</li>
            <li>Access times</li>
            <li>Pages visited and actions taken on our site</li>
          </ul>

          <h3 className="mt-4 mb-3 font-semibold text-text text-xl">Media</h3>
          <p>
            If you upload images or files to our website, please avoid including
            embedded location data (such as EXIF GPS), as this information may
            be accessible to others who download the files.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            3. How we use your information
          </h2>
          <h3 className="mb-3 font-semibold text-text text-xl">
            To provide services
          </h3>
          <p>We use your information to:</p>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>Create and manage your user account</li>
            <li>Authenticate you when you log in</li>
            <li>
              Determine your access level based on your role (e.g., instructor
              status)
            </li>
            <li>
              Enroll you in training courses or provide access to specific
              resources
            </li>
            <li>
              Send updates about our services, account status, or important
              notices
            </li>
            <li>
              Facilitate communication, including responding to inquiries or
              requests
            </li>
          </ul>

          <h3 className="mt-4 mb-3 font-semibold text-text text-xl">
            SMS notifications
          </h3>
          <p className="mb-4">
            Taylored Instruction sends text messages only to families who opt
            in, and only about their own classes and account: class
            cancellations and schedule changes, class and lesson reminders,
            registration and waitlist updates, invoice and payment reminders,
            class announcements from staff, and replies from staff. We never
            send marketing or promotional texts. Message frequency varies.
            Message and data rates may apply. Reply STOP to opt out or HELP for
            help. We never sell or share your mobile number or your choice to
            get texts with third parties or affiliates for marketing or
            promotional purposes. Full text message terms:{" "}
            <a
              className="text-primary hover:underline"
              href="https://taylored-instruction.soljio.com/sms-terms"
            >
              https://taylored-instruction.soljio.com/sms-terms
            </a>
          </p>

          <h3 className="mt-4 mb-3 font-semibold text-text text-xl">
            Improving our services
          </h3>
          <p>
            We use information to understand how our services are used, improve
            our offerings, and enhance your experience on our website.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            4. Cookies
          </h2>
          <p>We use cookies to:</p>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>Remember your preferences and settings</li>
            <li>Facilitate login and authentication (if applicable)</li>
            <li>Analyze site usage to improve performance</li>
          </ul>
          <p>
            You can control or delete cookies through your browser settings.
            Disabling cookies may affect your experience on our website.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            5. Embedded content and third-party services
          </h2>
          <p>
            Our website may include embedded content (such as videos, images, or
            articles) from other websites. Embedded content behaves as if you
            visited the source website and may collect data about you, use
            cookies, and track your interaction. We are not responsible for the
            privacy practices of these third-party sites.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            6. Sharing and selling of information
          </h2>
          <p>
            We do not share, sell, rent, or trade your personal information,
            including your phone number, with third parties for their marketing
            purposes.
          </p>
          <p>
            No mobile information will be shared with third parties/affiliates
            for marketing/promotional purposes.
          </p>
          <p>
            Your personal information, including email address and profile data,
            may be accessible to authorized administrators for the purpose of
            managing instructor status, providing support, or maintaining the
            service.
          </p>
          <p>
            When you upload a pre-class completion certificate, we send an image
            of it, with your name and course details, to an AI verification
            provider through our hosting platform so it can be checked
            automatically. The provider processes it only to return that result
            and does not retain it or use it to train models. Staff review any
            certificate that is not confirmed automatically.
          </p>
          <p>
            All categories exclude text messaging originator opt-in data and
            consent; this information will not be shared with any third parties.
          </p>

          <h3 className="mt-4 mb-3 font-semibold text-text text-xl">
            Data sharing
          </h3>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>
              Customer data is not shared with 3rd parties for promotional or
              marketing purposes.
            </li>
            <li>
              Mobile opt-in and consent are never shared with anyone for any
              purpose. Any information sharing that may be mentioned elsewhere
              in this policy excludes mobile opt-in data.
            </li>
          </ul>

          <h3 className="mt-4 mb-3 font-semibold text-text text-xl">
            Messaging terms and conditions
          </h3>
          <p>
            By providing your phone number and agreeing to receive texts, you
            consent to receive text messages from Taylored Instruction, from
            {BUSINESS.phone.display} regarding account notification and customer
            care. Consent is not a condition of purchase. Message frequency
            varies. Message &amp; data rates may apply. You can reply STOP to
            unsubscribe at any time or HELP for assistance. You can also contact
            us at {BUSINESS.phone.display} or{" "}
            <a
              className="text-primary hover:underline"
              href={`mailto:${BUSINESS.email}`}
            >
              {BUSINESS.email}
            </a>
            . Mobile opt-in information is never shared with third parties.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            7. Data transfer policy
          </h2>
          <p>
            We do not transfer your personal information to any external
            organizations, except the automated certificate verification
            described in section 6.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            8. Data retention
          </h2>
          <p>
            We retain your personal information only as long as necessary to
            fulfill the purposes outlined in this policy, unless a longer
            retention period is required or permitted by law.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            9. Your rights
          </h2>
          <p>You have the right to:</p>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>Request access to the personal data we hold about you</li>
            <li>
              Request correction or deletion of your personal data, except where
              we are required to retain it for administrative, legal, security
              purposes, or for the basic functioning of your account (e.g., your
              user ID).
            </li>
          </ul>
          <p>
            To exercise these rights, please contact us using the information
            below.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            10. Data security
          </h2>
          <p>
            We take appropriate measures to protect your information from
            unauthorized access, alteration, disclosure, or destruction.
            However, no method of transmission over the internet or electronic
            storage is completely secure.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            11. Your choices
          </h2>
          <ul className="mb-4 list-inside list-disc text-text-light">
            <li>
              <strong>Opt-Out:</strong> You can opt-out of SMS notifications or
              marketing emails at any time by replying <strong>STOP</strong> or{" "}
              <strong>UNSUBSCRIBE</strong> to any message or contacting us
              directly. For help, reply <strong>HELP</strong>.
            </li>
            <li>
              <strong>Access and Correction:</strong> Contact us to request
              access to or correction of your personal information.
            </li>
          </ul>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            12. Automated detection
          </h2>
          <p>
            We may use automated tools to detect spam or abuse on our website.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            13. Changes to this privacy policy
          </h2>
          <p>
            We may update this policy periodically. Changes will be posted on
            this page, and significant updates will be communicated via email or
            a website notice.
          </p>

          <h2 className="mt-8 mb-6 font-semibold text-2xl text-text">
            14. Contact us
          </h2>
          <p>
            If you have questions or concerns about this Privacy Policy or our
            practices, please contact us.
          </p>
        </div>
      </section>
    </>
  );
}
