import type { Metadata } from "next";
import { NewStaffOrder } from "@/components/admin/shop-staff-order";

export const metadata: Metadata = {
  title: "New shop order · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <NewStaffOrder />;
}
