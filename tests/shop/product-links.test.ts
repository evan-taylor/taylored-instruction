import { describe, expect, it } from "vitest";
import {
  PRODUCT_LINKS,
  productLinks,
  SHOP_AEDS_HREF,
} from "@/lib/service-links";

describe("productLinks", () => {
  it("lists AED sales, categories A to Z, then Shop all", () => {
    expect(
      productLinks([
        { label: "Training manikins", href: "/shop/category/manikins" },
        { label: "AEDs", href: SHOP_AEDS_HREF },
        { label: "Instructor supplies", href: "/shop/category/supplies" },
        { label: "First aid kits", href: "/shop/category/first-aid" },
      ]).map((link) => link.label)
    ).toEqual([
      "AED sales",
      "First aid kits",
      "Instructor supplies",
      "Training manikins",
      "Shop all products",
    ]);
  });

  it("keeps Shop all last with no categories", () => {
    expect(productLinks([]).map((link) => link.href)).toEqual([
      "/aeds",
      "/shop",
    ]);
  });

  it("has one AED entry in the header menu", () => {
    const aedLinks = PRODUCT_LINKS.filter((link) =>
      link.label.toLowerCase().includes("aed")
    );
    expect(aedLinks).toEqual([{ label: "AED sales", href: "/aeds" }]);
    expect(PRODUCT_LINKS.at(-1)?.href).toBe("/shop");
  });
});
