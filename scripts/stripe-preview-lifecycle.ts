import { createHash } from "node:crypto";
import type Stripe from "stripe";

export const PREVIEW_REPOSITORY = "taylor-labs-co/taylored-instruction";
// The repository moved between these owners. Endpoints keep the name they were
// tagged with, so both stay recognized.
const PREVIEW_REPOSITORIES = [
  PREVIEW_REPOSITORY,
  "evan-taylor/taylored-instruction",
];
// A transfer keeps this ID, while the old name could later belong to a fork.
const REPOSITORY_API = "https://api.github.com/repositories/981819105";
const PREVIEW_URL =
  /^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.convex\.site\/registration\/stripe$/;

export function previewMetadata(branch: string) {
  if (!branch || branch.length > 500) {
    throw new Error("Preview builds require an exact VERCEL_GIT_COMMIT_REF");
  }
  return { repository: PREVIEW_REPOSITORY, branch, environment: "preview" };
}

export function isOwnedPreview(endpoint: Stripe.WebhookEndpoint) {
  return (
    !endpoint.livemode &&
    PREVIEW_URL.test(endpoint.url) &&
    PREVIEW_REPOSITORIES.includes(endpoint.metadata.repository) &&
    endpoint.metadata.environment === "preview" &&
    Boolean(endpoint.metadata.branch)
  );
}

export function previewCreationKey(url: string, previousSecret: string) {
  return `registration-preview:${createHash("sha256")
    .update(JSON.stringify([url, previousSecret]))
    .digest("hex")}`;
}

type Pull = {
  head: { ref: string; repo: { full_name: string } | null };
  state: "open" | "closed";
};

function githubHeaders(token?: string) {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function currentRepository(
  request: typeof fetch = fetch,
  token = process.env.GITHUB_TOKEN
) {
  const response = await request(REPOSITORY_API, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error("GitHub repository lookup failed; no cleanup is safe");
  }
  const repository: { full_name?: string } | null = await response.json();
  const name = repository?.full_name;
  if (!(name && PREVIEW_REPOSITORIES.includes(name))) {
    throw new Error("Unexpected repository owner; no preview cleanup is safe");
  }
  return name;
}

export async function branchIsRetired(
  branch: string,
  repository: string,
  request: typeof fetch = fetch,
  token = process.env.GITHUB_TOKEN
) {
  const headers = githubHeaders(token);
  // GitHub finds no pull requests when this names a former owner.
  const [owner] = repository.split("/");
  const pulls: Pull[] = [];
  async function readPage(page: number): Promise<void> {
    const query = new URLSearchParams({
      state: "all",
      head: `${owner}:${branch}`,
      per_page: "100",
      page: String(page),
    });
    const response = await request(`${REPOSITORY_API}/pulls?${query}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error("GitHub PR lookup failed; no preview cleanup is safe");
    }
    const batch: Pull[] = await response.json();
    if (
      !Array.isArray(batch) ||
      batch.some(
        (pull) =>
          !(
            pull?.head?.ref &&
            ["open", "closed"].includes(pull.state) &&
            (pull.head.repo === null ||
              typeof pull.head.repo?.full_name === "string")
          )
      )
    ) {
      throw new Error("Invalid GitHub PR response");
    }
    pulls.push(...batch);
    if (batch.length === 100) {
      await readPage(page + 1);
    }
  }
  await readPage(1);
  const matching = pulls.filter(
    (pull) =>
      pull.head.ref === branch &&
      PREVIEW_REPOSITORIES.includes(pull.head.repo?.full_name ?? "")
  );
  if (matching.length > 0) {
    return matching.every((pull) => pull.state === "closed");
  }
  const response = await request(
    `${REPOSITORY_API}/branches/${encodeURIComponent(branch)}`,
    { headers, signal: AbortSignal.timeout(15_000) }
  );
  if (response.status === 404) {
    return true;
  }
  if (!response.ok) {
    throw new Error("GitHub branch lookup failed; no preview cleanup is safe");
  }
  return false;
}

/** Checks branches against the repository's current owner, looked up once. */
export function retirementCheck(
  request: typeof fetch = fetch,
  token = process.env.GITHUB_TOKEN
) {
  let repository: Promise<string> | undefined;
  return async (branch: string) => {
    repository ??= currentRepository(request, token);
    return branchIsRetired(branch, await repository, request, token);
  };
}

export async function cleanupPreviews(
  stripe: Stripe,
  endpoints: Stripe.WebhookEndpoint[],
  protectedBranch?: string,
  retired = retirementCheck()
) {
  const candidates = endpoints.filter(
    (endpoint) =>
      isOwnedPreview(endpoint) && endpoint.metadata.branch !== protectedBranch
  );
  const branches = [
    ...new Set(candidates.map((entry) => entry.metadata.branch)),
  ];
  const decisions = await Promise.all(
    branches.map(async (branch) => [branch, await retired(branch)] as const)
  );
  const eligible = new Map(decisions);
  const removed = await Promise.all(
    candidates
      .filter((endpoint) => eligible.get(endpoint.metadata.branch))
      .map(async (endpoint) => {
        const current = await stripe.webhookEndpoints
          .retrieve(endpoint.id)
          .catch((error: unknown) => {
            if (isMissing(error)) {
              return null;
            }
            throw error;
          });
        if (!current) {
          return endpoint.id;
        }
        if (
          !isOwnedPreview(current) ||
          current.metadata.branch !== endpoint.metadata.branch ||
          !(await retired(current.metadata.branch))
        ) {
          return null;
        }
        await stripe.webhookEndpoints
          .del(current.id)
          .catch((error: unknown) => {
            if (!isMissing(error)) {
              throw error;
            }
          });
        return current.id;
      })
  );
  return endpoints.filter((endpoint) => !removed.includes(endpoint.id));
}

function isMissing(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "resource_missing"
  );
}

export function assertPreviewTarget(
  url: string,
  endpoint?: Stripe.WebhookEndpoint
) {
  if (!PREVIEW_URL.test(url) || endpoint?.livemode) {
    throw new Error("Preview webhook must be a test endpoint on a Convex site");
  }
}
