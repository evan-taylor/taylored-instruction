import { afterEach, describe, expect, it, vi } from "vitest";

const connection = vi.fn();
const getRevnuPosts = vi.fn();

vi.mock("next/server", () => ({ connection }));
vi.mock("@/lib/revnu", () => ({
  buildRevnuSitemap: (posts: { canonicalUrl: string }[]) =>
    posts.map((post) => ({ url: post.canonicalUrl })),
  getRevnuPosts,
}));

const { default: blogSitemap } = await import("@/app/(marketing)/blog/sitemap");

afterEach(() => {
  vi.clearAllMocks();
});

describe("Blog sitemap freshness", () => {
  it("waits for a request before reading Revnu, so the build cannot freeze it", async () => {
    let release: () => void = () => undefined;
    connection.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    getRevnuPosts.mockResolvedValue([
      { canonicalUrl: "https://tayloredinstruction.com/blog/new-post" },
    ]);

    const rendered = blogSitemap();
    await Promise.resolve();
    expect(getRevnuPosts).not.toHaveBeenCalled();

    release();
    await expect(rendered).resolves.toEqual([
      { url: "https://tayloredinstruction.com/blog/new-post" },
    ]);
  });

  it("lists a post as soon as the cached Revnu list includes it", async () => {
    connection.mockResolvedValue(undefined);
    getRevnuPosts.mockResolvedValueOnce([
      { canonicalUrl: "https://tayloredinstruction.com/blog/old-post" },
    ]);
    getRevnuPosts.mockResolvedValueOnce([
      { canonicalUrl: "https://tayloredinstruction.com/blog/new-post" },
      { canonicalUrl: "https://tayloredinstruction.com/blog/old-post" },
    ]);

    await blogSitemap();
    const urls = (await blogSitemap()).map((entry) => entry.url);

    expect(urls).toContain("https://tayloredinstruction.com/blog/new-post");
  });
});
