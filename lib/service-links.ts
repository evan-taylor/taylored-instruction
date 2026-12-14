export type SiteLink = {
  label: string;
  href: string;
};

export const AHA_COURSE_LINKS: SiteLink[] = [
  { label: "BLS", href: "/bls" },
  { label: "Heartsaver", href: "/heartsaver" },
  { label: "Instructor training", href: "/aha-instructor-training" },
];

export const HSI_COURSE_LINKS: SiteLink[] = [
  { label: "First Aid, CPR and AED", href: "/hsi-first-aid-cpr-aed" },
];

export const RED_CROSS_COURSE_LINKS: SiteLink[] = [
  { label: "Basic Life Support (BLS)", href: "/bls#red-cross-bls" },
  {
    label: "Adult and Pediatric First Aid/CPR/AED",
    href: "/first-aid-cpr-aed",
  },
  { label: "Lifeguarding", href: "/lifeguarding" },
  { label: "Lifeguarding instructor", href: "/lifeguarding-instructor" },
  {
    label: "Lifeguarding instructor trainer",
    href: "/lifeguarding-instructor-trainer",
  },
  { label: "Water Safety Instructor", href: "/water-safety-instructor" },
  { label: "First Aid/CPR/AED instructor", href: "/fa-cpr-aed-instructor" },
];

const AED_SALES_LINK: SiteLink = { label: "AED sales", href: "/aeds" };

export const TRAINING_SERVICE_LINKS: SiteLink[] = [
  { label: "Register for classes", href: "/classes" },
  { label: "Group training", href: "/group-training" },
  { label: "Corporate training", href: "/corporate-training" },
  AED_SALES_LINK,
];

export const SHOP_AEDS_HREF = "/shop/category/aeds";

export const SHOP_CATEGORY_LINKS: SiteLink[] = [
  { label: "AEDs", href: SHOP_AEDS_HREF },
  { label: "Instructor supplies", href: "/shop/category/instructor-supplies" },
];

const SHOP_ALL_LINK: SiteLink = { label: "Shop all products", href: "/shop" };

const byLabel = (links: SiteLink[]) =>
  [...links].sort((a, b) => a.label.localeCompare(b.label));

/**
 * The Products menu: marketing pages first, then shop categories A to Z, then
 * Shop all. The AED sales page covers AEDs, so the shop's AED category is left
 * out to avoid a second AED entry.
 */
export const productLinks = (categories: SiteLink[]): SiteLink[] => [
  AED_SALES_LINK,
  ...byLabel(categories.filter((link) => link.href !== SHOP_AEDS_HREF)),
  SHOP_ALL_LINK,
];

export const PRODUCT_LINKS = productLinks(SHOP_CATEGORY_LINKS);

export const SHOP_LINKS: SiteLink[] = [
  ...byLabel(SHOP_CATEGORY_LINKS),
  SHOP_ALL_LINK,
];
