import { afterEach, describe, expect, it, vi } from "vitest";

const getRevnuPostMetadata = vi.fn();
const renderRevnuPost = vi.fn();
const notFoundError = new Error("NEXT_NOT_FOUND");

const cacheTag = vi.fn();

vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw notFoundError;
  },
}));
vi.mock("@/components/blog/revnuPostRoute", () => ({
  getRevnuPostMetadata,
  renderRevnuPost,
}));
vi.mock("@/lib/revnu", () => ({
  getRevnuPostCacheTag: (slug: string) => `revnu-post:${slug}`,
  getRevnuPosts: vi.fn(),
  REVNU_CACHE_TAG: "revnu",
}));

const { default: BlogPostPage, generateMetadata } = await import(
  "@/app/(marketing)/blog/[...slug]/page"
);

const props = (slug: string[]) => ({ params: Promise.resolve({ slug }) });

afterEach(() => {
  vi.clearAllMocks();
});

describe("blog post page", () => {
  it.each([
    [["e24b46ae7bde468cbf342918f93335ca.txt"]],
    [
      [
        "chrome-extension:",
        "mloajfnmjckfjbeeofcdaecbelnblden",
        "resources",
        "images",
        "close.svg",
      ],
    ],
    [["translatedByGoogle.png"]],
    [["__empty-blog-static-param__"]],
  ])("404s %j without looking it up", async (slug) => {
    await expect(BlogPostPage(props(slug))).rejects.toBe(notFoundError);
    const metadata = await generateMetadata(props(slug));

    expect(metadata.robots).toMatchObject({ index: false });
    expect(renderRevnuPost).not.toHaveBeenCalled();
    expect(getRevnuPostMetadata).not.toHaveBeenCalled();
  });

  it("looks up a slug-shaped path", async () => {
    renderRevnuPost.mockResolvedValue("article");
    getRevnuPostMetadata.mockResolvedValue({ title: "AED guide" });
    const slug = ["aed-device-for-small-business"];

    await expect(BlogPostPage(props(slug))).resolves.toBe("article");
    await expect(generateMetadata(props(slug))).resolves.toEqual({
      title: "AED guide",
    });
    expect(renderRevnuPost).toHaveBeenCalledWith(
      "/aed-device-for-small-business"
    );
    expect(cacheTag).toHaveBeenCalledWith("revnu");
    expect(cacheTag).toHaveBeenCalledWith(
      "revnu-post:aed-device-for-small-business"
    );
  });
});
