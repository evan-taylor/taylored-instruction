import type { Metadata } from "next";
import { Inventory } from "@/components/admin/inventory";

export const metadata: Metadata = {
  title: "Inventory · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <Inventory />;
}
