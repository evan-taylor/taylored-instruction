import type { Metadata } from "next";
import { InstructorShop } from "@/components/shop/instructor-shop";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Instructor shop | Taylored Instruction",
  description:
    "eCards and course materials for Taylored Instruction instructors and aligned instructors.",
  path: "/instructor/shop",
  noIndex: true,
});

export default function InstructorShopPage() {
  return <InstructorShop />;
}
