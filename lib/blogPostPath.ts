const postSlugSegmentPattern = /^[\w-]+$/;

/**
 * Revnu canonical paths are slug segments of letters, digits, hyphens and
 * underscores. Anything else (file names, scheme-like segments, probes) can
 * never be a post, so it is a 404 without asking Revnu.
 */
export const isBlogPostPath = (canonicalPath: string) => {
  const segments = canonicalPath.split("/").slice(1);
  return (
    segments.length > 0 &&
    segments.every((segment) => postSlugSegmentPattern.test(segment))
  );
};
