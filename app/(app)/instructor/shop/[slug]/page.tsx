import type { Metadata } from "next";
import { InstructorProduct } from "@/components/shop/instructor-shop";
import { buildPageMetadata } from "@/lib/seo";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return buildPageMetadata({
    title: "Instructor shop | Taylored Instruction",
    description: "Instructor-only products from Taylored Instruction.",
    path: `/instructor/shop/${slug}`,
    noIndex: true,
  });
}

export default async function InstructorProductPage({ params }: Props) {
  const { slug } = await params;
  return <InstructorProduct slug={slug} />;
}
