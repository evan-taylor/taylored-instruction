import Link from "next/link";
import ClassPageLayout, {
  ClassPageSection,
} from "@/components/ClassPageLayout";
import {
  CERTIFICATION_FACTS,
  FaqSection,
  QuickFacts,
} from "@/components/ServicePageSections";
import { lifeguardInstructorFAQs } from "@/lib/faqSchema";

const linkClassName = "font-medium text-primary hover:underline";

export default function LifeguardingInstructorPageContent() {
  return (
    <ClassPageLayout
      badgeLabel="Instructor training"
      course="lifeguarding-instructor"
      courseName="Lifeguarding Instructor"
      image={{
        alt: "Lifeguarding instructor course training",
        src: "/lifeguard-training.jpeg",
      }}
      resources={[{ href: "/contact", label: "Request course fact sheet" }]}
      secondaryActions={[{ href: "/contact", label: "Host this course" }]}
      subtitle="Train to teach Red Cross Lifeguarding courses through blended online and in-person sessions led by an Instructor Trainer."
      title="American Red Cross Lifeguarding Instructor Course"
    >
      <QuickFacts
        facts={[
          { label: "Certifying body", value: "American Red Cross" },
          {
            label: "Format",
            value:
              "Blended: online session, then in-person classroom and in-water sessions",
          },
          {
            label: "Who it's for",
            value:
              "Current Red Cross lifeguards, 17 or older, who want to teach Lifeguarding",
          },
          ...CERTIFICATION_FACTS,
        ]}
      />

      <ClassPageSection title="Course overview">
        <p>
          The Lifeguarding Instructor course prepares instructor candidates to
          teach American Red Cross Lifeguarding courses. Candidates learn to
          plan and deliver effective training sessions, evaluate participant
          skills, and manage course administration using Red Cross program
          materials.
        </p>
      </ClassPageSection>

      <ClassPageSection title="Prerequisites">
        <ul className="list-disc space-y-2 pl-5">
          <li>Minimum age of 17 by the last day of the course.</li>
          <li>
            Possess a current basic-level certification in American Red Cross
            Lifeguarding Including Deep Water with CPR/AED for Professional
            Rescuers and First Aid.
          </li>
          <li>
            Obtain instructor and participant course materials before starting
            the course.
          </li>
          <li>
            Successfully complete the online session of the Lifeguarding
            Instructor course prior to the precourse session.
          </li>
          <li>
            Successfully complete the prerequisite skill assessment scenario.
          </li>
        </ul>
      </ClassPageSection>

      <ClassPageSection title="Course format and length">
        <p>
          This is a blended learning course consisting of an online session
          completed independently, followed by instructor-led classroom and
          in-water sessions.
        </p>
        <p>
          Session dates and times vary by class, so check the listing on the
          schedule. Finish the online session before the precourse, because the
          in-person sessions start with the prerequisite skill assessment.
        </p>
        <p>
          Upon successful completion, participants earn the American Red Cross
          Lifeguarding Instructor certification.
        </p>
      </ClassPageSection>

      <ClassPageSection title="Course materials">
        <p>
          Lifeguarding Instructor candidates should obtain and review the
          following r.24 materials before attending:
        </p>
        <ul className="list-disc space-y-2 pl-5">
          <li>Lifeguarding Instructor&apos;s Manual.</li>
          <li>Lifeguarding Instructor&apos;s Deck Book.</li>
          <li>Lifeguarding Manual, digital or print.</li>
          <li>Lifeguarding course videos.</li>
          <li>Lifeguarding Course Presentation for Instructor-Led Training.</li>
        </ul>
      </ClassPageSection>

      <ClassPageSection title="What you will learn">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            How to teach and evaluate Red Cross Lifeguarding course
            participants.
          </li>
          <li>
            Effective demonstration, practice, and feedback strategies for
            in-water skills.
          </li>
          <li>
            How to use the Instructor Manual, course outlines, and Red Cross
            administrative tools.
          </li>
          <li>
            How to set up safe training environments and manage scenarios.
          </li>
        </ul>
      </ClassPageSection>

      <ClassPageSection title="Successful completion">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Complete the Lifeguarding Instructor Course online session and
            prerequisite skill assessment scenario.
          </li>
          <li>
            Complete skill practice and polish sessions while demonstrating
            instructor-level competency.
          </li>
          <li>
            Attend the entire course and actively participate in all class
            sessions and activities.
          </li>
          <li>
            Successfully complete teaching assignments and pass the final
            written exam with a minimum score of 80%.
          </li>
        </ul>
      </ClassPageSection>

      <ClassPageSection title="Certification and recertification">
        <p>
          Candidates who successfully complete the course are issued the
          American Red Cross Lifeguarding Instructor certificate, valid for 2
          years.
        </p>
        <p>
          To maintain certification, instructors must complete the Lifeguarding
          Instructor Recertification blended learning course within the 2-year
          certification period. If expired, instructors are eligible to
          participate in recertification for up to 1 year past expiration, but
          this grace period does not extend certification.
        </p>
      </ClassPageSection>

      <ClassPageSection title="Who leads the course">
        <p>
          Lifeguarding Instructor courses are led by a Red Cross Lifeguarding
          Instructor Trainer. Our founder, Evan Taylor, holds that rating, and
          also trains Water Safety Instructors and First Aid/CPR/AED
          instructors. Once you certify, you can teach through a Red Cross
          Training Provider, and new instructors can{" "}
          <Link className={linkClassName} href="/alignment">
            align with Taylored Instruction
          </Link>
          .
        </p>
        <p>
          We teach in Vancouver, WA, and serve Camas, Portland, San Luis Obispo
          and the surrounding areas. Aquatic facilities can host a course for
          their own staff; use the Host this course button above to get in
          touch. For background, read{" "}
          <Link
            className={linkClassName}
            href="/blog/how-to-become-lifeguard-instructor"
          >
            how to become a lifeguard instructor
          </Link>
          .
        </p>
      </ClassPageSection>

      <FaqSection faqs={lifeguardInstructorFAQs} />
    </ClassPageLayout>
  );
}
