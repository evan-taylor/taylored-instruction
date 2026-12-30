import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { notFound } from "next/navigation";
import {
  getRevnuPostMetadata,
  renderRevnuPost,
} from "@/components/blog/revnuPostRoute";
import { isBlogPostPath } from "@/lib/blogPostPath";
import {
  getRevnuPostCacheTag,
  getRevnuPosts,
  REVNU_CACHE_TAG,
} from "@/lib/revnu";
import { buildPageMetadata } from "@/lib/seo";

type BlogPostPageProps = {
  params: Promise<{
    slug: string[];
  }>;
};

const emptyBlogStaticParamsSlug = "__empty-blog-static-param__";

const toCanonicalPath = (slug: string[]) => `/${slug.join("/")}`;

const isPostSlug = (slug: string[]) =>
  !slug.includes(emptyBlogStaticParamsSlug) &&
  isBlogPostPath(toCanonicalPath(slug));

export async function generateStaticParams() {
  "use cache";
  const posts = await getRevnuPosts().catch(() => []);

  if (posts.length === 0) {
    return [{ slug: [emptyBlogStaticParamsSlug] }];
  }

  return posts.map((post) => ({
    slug: post.canonicalPath.slice(1).split("/"),
  }));
}

export async function generateMetadata(
  props: BlogPostPageProps
): Promise<Metadata> {
  "use cache";
  const { slug } = await props.params;
  const canonicalPath = toCanonicalPath(slug);
  const metadata = isPostSlug(slug)
    ? await getRevnuPostMetadata(canonicalPath)
    : null;

  return (
    metadata ??
    buildPageMetadata({
      title: "Blog Post Not Found",
      description:
        "The requested blog post could not be found on Taylored Instruction.",
      noIndex: true,
      path: `/blog${canonicalPath}`,
    })
  );
}

export default async function BlogPostPage(props: BlogPostPageProps) {
  "use cache";
  cacheLife("minutes");
  cacheTag(REVNU_CACHE_TAG);

  const { slug } = await props.params;
  const postSlug = slug.at(-1);
  if (!(postSlug && isPostSlug(slug))) {
    notFound();
  }
  cacheTag(getRevnuPostCacheTag(postSlug));

  return await renderRevnuPost(toCanonicalPath(slug));
}
