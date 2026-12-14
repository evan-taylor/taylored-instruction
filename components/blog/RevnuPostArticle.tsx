import { IconArrowRight } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import Image from "next/image";
import Link from "next/link";
import { BlogClassCta } from "@/components/blog/BlogClassCta";
import { LOCATIONS, locationName, locationPath } from "@/lib/locations";
import {
  ALL_CLASSES,
  classForPost,
  isLocalClassPost,
  relatedCourseForPost,
} from "@/lib/related-course";
import { type RevnuPostResponse, rewriteRevnuBodyLinks } from "@/lib/revnu";
import { generateJSONLD } from "@/lib/structuredData";

const heroImageWidth = 1200;
const heroImageHeight = 675;

const LINK = "font-medium text-primary underline-offset-2 hover:underline";

const [HOME_CITY, ...OTHER_CITIES] = LOCATIONS;

const citySeparator = (index: number) => {
  if (index === 0) {
    return "";
  }
  return index === OTHER_CITIES.length - 1 ? " and " : ", ";
};

const CityLinks = () => (
  <p className="mt-2 text-slate-600">
    Prefer to train in person? See{" "}
    <Link className={LINK} href={locationPath(HOME_CITY)}>
      {HOME_CITY.anchor}
    </Link>
    , or training for{" "}
    {OTHER_CITIES.map((city, index) => (
      <span key={city.slug}>
        {citySeparator(index)}
        <Link className={LINK} href={locationPath(city)}>
          {locationName(city)}
        </Link>
      </span>
    ))}
    .
  </p>
);

const formatPublishedDate = (date: Date) =>
  date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

export const RevnuPostArticle = ({
  data,
  postPaths,
}: {
  data: RevnuPostResponse;
  postPaths: string[];
}) => {
  const { post } = data;
  const publishedAt = new Date(post.publishedAt);
  const course = relatedCourseForPost(post);
  const postClass = classForPost(post);

  return (
    <article className="bg-white">
      {data.jsonLd.map((schema) => (
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD is escaped by generateJSONLD
          dangerouslySetInnerHTML={generateJSONLD(schema)}
          key={JSON.stringify(schema)}
          type="application/ld+json"
        />
      ))}

      <section className="border-slate-100 border-b bg-slate-50">
        <div className="container mx-auto max-w-4xl px-4 py-14">
          <Link
            className="font-medium text-primary text-sm hover:underline"
            href="/blog"
          >
            Back to blog
          </Link>
          <h1 className="mt-4 font-bold text-4xl text-slate-900 leading-tight md:text-5xl">
            {post.title}
          </h1>
          <p className="mt-5 text-lg text-slate-700 leading-relaxed">
            {post.metaDescription}
          </p>
          <p className="mt-4 text-slate-500 text-sm">
            Published{" "}
            <time dateTime={publishedAt.toISOString()}>
              {formatPublishedDate(publishedAt)}
            </time>
          </p>
        </div>
      </section>

      {post.heroImageUrl ? (
        <section className="container mx-auto max-w-5xl px-4 pt-10">
          <Image
            alt={post.title}
            className="aspect-video w-full rounded-xl object-cover"
            fetchPriority="high"
            height={heroImageHeight}
            preload
            src={post.heroImageUrl}
            unoptimized
            width={heroImageWidth}
          />
        </section>
      ) : null}

      <section className="container mx-auto max-w-4xl px-4 py-12">
        <div
          className="revnu-post-body text-lg"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Revnu escapes raw HTML and rejects javascript: URLs
          dangerouslySetInnerHTML={{
            __html: rewriteRevnuBodyLinks(post.body.html, postPaths),
          }}
        />
      </section>

      <section className="container mx-auto max-w-4xl px-4 pb-16">
        <aside
          aria-labelledby="take-the-class"
          className="rounded-xl border border-slate-200 bg-slate-50 p-6 md:p-8"
        >
          <h2 className="font-bold text-2xl text-slate-900" id="take-the-class">
            Take the class
          </h2>
          <Link
            className="mt-3 inline-flex items-center gap-1.5 font-semibold text-lg text-primary underline-offset-2 hover:underline"
            href={course.href}
          >
            {course.name}
            <IconArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
          {course.href === ALL_CLASSES.href ? null : (
            <p className="mt-2 text-slate-600">
              Or{" "}
              <Link className={LINK} href={ALL_CLASSES.href}>
                browse all upcoming classes
              </Link>
              .
            </p>
          )}
          {isLocalClassPost(post) ? <CityLinks /> : null}
          {postClass ? <BlogClassCta course={postClass} /> : null}
        </aside>
      </section>
    </article>
  );
};
