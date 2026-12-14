import Link from "next/link";
import ClassPageLayout, {
  ClassPageSection,
} from "@/components/ClassPageLayout";
import { ClassesNearYou } from "@/components/locations/ClassesNearYou";
import { FaqSection, QuickFacts } from "@/components/ServicePageSections";
import { hsiFirstAidFAQs } from "@/lib/faqSchema";

const linkClassName = "font-medium text-primary hover:underline";

export default function HsiFirstAidCprAedPageContent() {
  return (
    <ClassPageLayout
      badgeLabel="HSI certification course"
      course="hsi-first-aid-cpr-aed"
      courseName="HSI First Aid, CPR and AED"
      image={{
        alt: "Students practicing CPR on manikins",
        src: "/CPR-Training-Getty-Images-scaled.jpg",
      }}
      resources={[{ href: "/contact", label: "Ask about this course" }]}
      subtitle="Adult first aid plus CPR and AED for adults, children and infants. Online coursework, then a hands-on skills session."
      title="HSI First Aid, CPR and AED"
    >
      <QuickFacts
        facts={[
          {
            label: "Certifying body",
            value: "Health & Safety Institute (HSI)",
          },
          {
            label: "Program",
            value: "HSI First Aid | CPR AED, 2025 Guidelines",
          },
          {
            label: "Certification",
            value: "First Aid | Adult, Child, and Infant CPR AED",
          },
          {
            label: "Format",
            value:
              "Blended: HSI's online course, then an in-person skills session",
          },
          {
            label: "Who it's for",
            value:
              "Workplace responders and anyone outside healthcare who needs first aid and CPR/AED certification",
          },
          { label: "Card valid for", value: "2 years" },
          { label: "Your card", value: "HSI digital card, sent by email" },
          {
            label: "Dates, times and prices",
            value: (
              <Link className={linkClassName} href="/classes">
                See the live class schedule
              </Link>
            ),
          },
        ]}
      />

      <ClassPageSection title="About this course">
        <p>
          HSI First Aid | CPR AED is the Health &amp; Safety Institute's first
          aid and CPR program for people who aren't healthcare providers. This
          class certifies you in adult first aid and in CPR and AED use for
          adults, children and infants. HSI calls this certification First Aid |
          Adult, Child, and Infant CPR AED.
        </p>
        <p>
          The program conforms with the 2025 American Heart Association
          Guidelines Update for CPR and ECC and reflects the latest ILCOR
          treatment recommendations. Taylored Instruction is an approved HSI
          Training Center, and every class is taught by an authorized HSI
          instructor.
        </p>
      </ClassPageSection>

      <ClassPageSection title="What you practice">
        <ul className="list-disc space-y-2 pl-5">
          <li>Checking an ill or injured person and calling 911</li>
          <li>
            High-quality CPR and AED use for adults, children and infants,
            including breaths with a CPR mask
          </li>
          <li>Choking care for adults, children and infants</li>
          <li>Controlling severe bleeding, including tourniquet use</li>
          <li>
            Shock, burns, eye injuries, broken bones, sprains, head and spine
            injuries, and concussion
          </li>
          <li>
            Sudden illness: chest pain, stroke, fainting, seizures, diabetic
            emergencies, asthma, severe allergic reactions and suspected opioid
            overdose
          </li>
          <li>Poisoning, bites and stings, and heat and cold emergencies</li>
        </ul>
        <p>
          The first aid lessons are written for adults. If you need pediatric
          first aid for a child care license, take{" "}
          <Link className={linkClassName} href="/first-aid-cpr-aed">
            Red Cross Adult and Pediatric First Aid/CPR/AED
          </Link>{" "}
          instead. HSI says this course isn't meant for that requirement.
        </p>
      </ClassPageSection>

      <ClassPageSection title="How the blended course works">
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            <strong>Register for a skills session.</strong> After you register,
            you get access to HSI's online course.
          </li>
          <li>
            <strong>Do the online part at your own pace.</strong> Videos and
            short lessons cover the knowledge part of the course. HSI estimates
            about 3 hours. Finish it before your session.
          </li>
          <li>
            <strong>Come to the skills session.</strong> You practice CPR on
            adult, child and infant manikins, use an AED trainer, and practice
            bleeding control and checking an injured person. The instructor
            checks each skill. HSI plans 1¾ to 3½ hours for this session,
            depending on class size, and each date on the schedule lists exact
            times.
          </li>
        </ol>
        <p>
          HSI expects the skills session to happen within 60 days of finishing
          the online part. There is no written exam unless your employer or
          licensing agency requires one.
        </p>
        <p>
          Wear clothes you can kneel on the floor in, and bring anything you
          need to read, such as glasses.
        </p>
      </ClassPageSection>

      <ClassPageSection title="What changed in the 2025 guidelines">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            For a choking adult or child, alternate 5 back blows with 5
            abdominal thrusts. For a choking infant, alternate 5 back blows with
            5 chest thrusts using the heel of one hand.
          </li>
          <li>
            Infant chest compressions use two thumbs with your hands around the
            chest, or the heel of one hand. The two-finger method is no longer
            recommended.
          </li>
          <li>
            There is new guidance for bystanders on suspected opioid overdose,
            including when to give naloxone.
          </li>
        </ul>
      </ClassPageSection>

      <ClassPageSection title="Certification">
        <p>
          When you pass the skills session, HSI issues a digital certification
          card by email. It is valid for 2 years, and employers can verify it
          with the QR code on the card letter.
        </p>
        <p>
          HSI says its programs are accepted by thousands of employers, state
          agencies and licensing boards, and that they meet the recommendations
          in OSHA's Best Practices Guide for workplace first aid programs. OSHA
          doesn't approve any course, so check with your employer if they name a
          provider. Online-only courses don't meet OSHA requirements, which is
          why every HSI card needs an in-person skills check.
        </p>
      </ClassPageSection>

      <ClassPageSection title="HSI, Red Cross or AHA?">
        <p>
          This course,{" "}
          <Link className={linkClassName} href="/first-aid-cpr-aed">
            Red Cross First Aid/CPR/AED
          </Link>{" "}
          and{" "}
          <Link className={linkClassName} href="/heartsaver">
            AHA Heartsaver First Aid CPR AED
          </Link>{" "}
          do the same job for most workplaces. Take the one your employer or
          licensing agency names, or any of them if they don't specify.
          Healthcare workers need{" "}
          <Link className={linkClassName} href="/bls">
            BLS
          </Link>{" "}
          instead.
        </p>
      </ClassPageSection>

      <ClassesNearYou>
        <p>
          We teach in Vancouver, WA, and serve Camas, Portland, San Luis Obispo
          and the surrounding areas. Each class on the schedule lists its exact
          location. Employers can book a private class for their team through{" "}
          <Link className={linkClassName} href="/group-training">
            group training
          </Link>
          .
        </p>
      </ClassesNearYou>

      <FaqSection faqs={hsiFirstAidFAQs} />
    </ClassPageLayout>
  );
}
