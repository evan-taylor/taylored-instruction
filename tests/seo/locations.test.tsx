import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocationsSection } from "@/components/home/LocationsSection";
import { Footer } from "@/components/layout/Footer";
import CityLandingPage from "@/components/locations/CityLandingPage";
import {
  ClassesNearYou,
  HomeCityCallout,
} from "@/components/locations/ClassesNearYou";
import {
  findLocation,
  LOCATIONS,
  locationPath,
  locationSchemas,
  sessionsIn,
} from "@/lib/locations";
import nextConfig from "@/next.config.js";
import { readPageContentFiles } from "@/scripts/page-last-modified.js";

const WORD = /\S+/gu;
const EM_DASH = /\u2014/u;
const NAMED_VENUE = /ymca|gold's gym/iu;

const session = (code: string, location: string) => ({
  code,
  title: `Class ${code}`,
  courseSlug: "lifeguarding-blended",
  firstStart: Date.UTC(2027, 0, 8, 17),
  lastEnd: Date.UTC(2027, 0, 8, 21),
  timeZone: "America/Los_Angeles",
  available: 6,
  price: 12_500,
  meetings: [
    {
      start: Date.UTC(2027, 0, 8, 17),
      end: Date.UTC(2027, 0, 8, 21),
      location,
    },
  ],
});

const sessions = [
  session("vpool", "Partner Pool: 100 Main St, Vancouver, WA 98660"),
  {
    ...session("vbls", "Partner Room: 300 Main St, Vancouver, WA 98660"),
    title: "Saturday skills session",
    courseSlug: "heartsaver-skills",
  },
  {
    ...session("cbls", "Partner Room: 400 NE 4th Ave, Camas, WA 98607"),
    title: "Saturday skills session",
    courseSlug: "heartsaver-skills",
  },
  session("cpool", "Partner Gym: 200 NE 3rd Ave, Camas, WA 98607"),
  session("pdx", "Office: 100 SW Main St, Portland, OR 97204"),
  session("bare", "915 Broadway St, Vancouver, WA 98660"),
  session("online", ""),
];

const courses = [
  { slug: "heartsaver-skills", title: "AHA Heartsaver First Aid CPR AED" },
  { slug: "lifeguarding-blended", title: "Red Cross Lifeguarding" },
];

const cityPage = (slug: string) => {
  const found = findLocation(slug);
  if (!found) {
    throw new Error(`Missing location ${slug}`);
  }
  return found;
};

describe("city landing pages", () => {
  it("keeps titles and descriptions within snippet limits", () => {
    for (const city of LOCATIONS) {
      expect(city.title.length, city.slug).toBeLessThanOrEqual(60);
      expect(city.description.length, city.slug).toBeLessThanOrEqual(155);
    }
  });

  it("gives every city a unique 400 to 700 word intro", () => {
    for (const city of LOCATIONS) {
      const words = city.intro.join(" ").match(WORD)?.length ?? 0;
      expect(words, city.slug).toBeGreaterThanOrEqual(400);
      expect(words, city.slug).toBeLessThanOrEqual(700);
    }
    for (const key of ["title", "description", "heading"] as const) {
      expect(new Set(LOCATIONS.map((city) => city[key])).size).toBe(
        LOCATIONS.length
      );
    }
  });

  it("keeps copy free of retired facts", () => {
    const copy = JSON.stringify(LOCATIONS);
    expect(copy).not.toContain("658");
    expect(copy).not.toContain("hovn");
    expect(copy).not.toMatch(EM_DASH);
    expect(copy).not.toMatch(NAMED_VENUE);
  });

  it("matches classes to a city by the first meeting's address", () => {
    const codes = (slug: string) =>
      sessionsIn(cityPage(slug), sessions).map((s) => s.code);
    expect(codes("vancouver-wa")).toEqual(["vpool", "vbls", "bare"]);
    expect(codes("camas-wa")).toEqual(["cbls", "cpool"]);
    expect(codes("portland-or")).toEqual(["pdx"]);
    expect(codes("san-luis-obispo-ca")).toEqual([]);
  });

  it("dates city pages by their route, components and config file", () => {
    const files: Record<string, string[]> = readPageContentFiles();
    expect(files["/cpr-classes"]).toEqual(
      expect.arrayContaining([
        "lib/locations.ts",
        "components/locations/CityLandingPage.tsx",
      ])
    );
  });

  it("links every city page with its own descriptive anchor", () => {
    expect(new Set(LOCATIONS.map((city) => city.anchor)).size).toBe(
      LOCATIONS.length
    );
    for (const html of [
      renderToStaticMarkup(<LocationsSection />),
      renderToStaticMarkup(
        <ClassesNearYou>
          <p>Intro</p>
        </ClassesNearYou>
      ),
    ]) {
      expect(html).toContain("Classes near you");
      for (const city of LOCATIONS) {
        expect(html).toContain(
          `href="${locationPath(city)}">${city.anchor}</a>`
        );
      }
    }
  });

  it("only points nearby fallbacks at real city pages", () => {
    const slugs = new Set(LOCATIONS.map((city) => city.slug));
    for (const city of LOCATIONS) {
      for (const slug of city.nearby) {
        expect(slugs.has(slug), `${city.slug} → ${slug}`).toBe(true);
      }
    }
  });

  it("renders local classes, or the closest ones when a city has none", () => {
    const vancouver = renderToStaticMarkup(
      <CityLandingPage
        courses={courses}
        location={cityPage("vancouver-wa")}
        nearby={[]}
        others={[]}
        sessions={sessionsIn(cityPage("vancouver-wa"), sessions)}
      />
    );
    expect(vancouver).toContain('href="/s/vpool"');
    expect(vancouver.indexOf('href="/s/vbls"')).toBeLessThan(
      vancouver.indexOf('href="/s/vpool"')
    );
    expect(vancouver).toContain("Other classes in Vancouver, WA");
    expect(vancouver).toContain("Partner Pool, Vancouver, WA");
    expect(vancouver).toContain("915 Broadway St, Suite 100");

    const slo = renderToStaticMarkup(
      <CityLandingPage
        location={cityPage("san-luis-obispo-ca")}
        nearby={sessionsIn(cityPage("camas-wa"), sessions)}
        others={[]}
        sessions={[]}
      />
    );
    expect(slo).toContain("No public classes are posted in San Luis Obispo");
    expect(slo).toContain("Closest upcoming classes");
    expect(slo).toContain('href="/s/cpool"');
  });

  it("never marks up review excerpts as Review or rating schema", () => {
    const json = JSON.stringify(locationSchemas(cityPage("vancouver-wa")));
    expect(json).not.toContain("Review");
    expect(json).not.toContain("aggregateRating");
  });

  it("marks up Vancouver as the local business and other cities as services", () => {
    const types = (slug: string) =>
      locationSchemas(cityPage(slug)).map((schema) => schema["@type"]);
    expect(types("vancouver-wa")).toEqual([
      "WebPage",
      "BreadcrumbList",
      "FAQPage",
      "LocalBusiness",
      "Service",
    ]);
    expect(types("portland-or")).toContain("Service");
    expect(types("portland-or")).not.toContain("LocalBusiness");
    const [, , , business] = locationSchemas(cityPage("vancouver-wa"));
    expect(JSON.stringify(business)).toContain('"postalCode":"98660"');
  });

  it("redirects retired /resources city pages to existing city pages", async () => {
    const paths = new Set(LOCATIONS.map(locationPath));
    const redirects = await nextConfig.redirects();
    const cityRedirects = redirects.filter((r: { destination: string }) =>
      r.destination.startsWith("/cpr-classes/")
    );
    expect(cityRedirects).toHaveLength(LOCATIONS.length);
    for (const redirect of cityRedirects) {
      expect(paths.has(redirect.destination)).toBe(true);
    }
  });

  it("leads the Vancouver page with CPR classes, the course comparison and who needs which card", () => {
    const vancouver = cityPage("vancouver-wa");
    expect(vancouver.title.startsWith("CPR Classes in Vancouver, WA")).toBe(
      true
    );
    expect(vancouver.heading).toBe("CPR Classes in Vancouver, WA");
    const html = renderToStaticMarkup(
      <CityLandingPage
        courses={courses}
        location={vancouver}
        nearby={sessionsIn(cityPage("camas-wa"), sessions)}
        others={[]}
        sessions={sessionsIn(vancouver, sessions).filter(
          (s) => s.code !== "vbls"
        )}
      />
    );
    expect(html).toContain(
      "Upcoming CPR, BLS and first aid classes in Vancouver, WA"
    );
    expect(html).toContain(
      "No public CPR, BLS and first aid classes are posted in Vancouver, WA"
    );
    expect(html).toContain("Closest upcoming CPR, BLS and first aid classes");
    expect(html).toContain('href="/s/cbls"');
    expect(html).not.toContain('href="/s/cpool"');
    expect(html).toContain('href="/contact"');
    expect(html).toContain("Every CPR option compared");
    for (const course of [
      "AHA Heartsaver First Aid CPR AED",
      "AHA BLS Provider",
      "Red Cross First Aid/CPR/AED",
      "Red Cross BLS",
    ]) {
      expect(html).toContain(course);
    }
    expect(html).toContain("Which CPR card do you need?");
    expect(html).toContain("WAC 296-800-150");
    expect(html).toContain("DCYF");
    expect(html).toContain("Sparrow S., Google review");
  });

  it("points course page callouts and the footer at the Vancouver CPR page", () => {
    const link =
      'href="/cpr-classes/vancouver-wa">CPR classes in Vancouver, WA</a>';
    for (const html of [
      renderToStaticMarkup(<HomeCityCallout after="after" before="before" />),
      renderToStaticMarkup(<Footer />),
    ]) {
      expect(html).toContain(link);
    }
  });
});
