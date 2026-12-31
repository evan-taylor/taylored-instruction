import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import {
  assertPreviewTarget,
  branchIsRetired,
  cleanupPreviews,
  currentRepository,
  isOwnedPreview,
  PREVIEW_REPOSITORY,
  previewCreationKey,
  previewMetadata,
  retirementCheck,
} from "../../scripts/stripe-preview-lifecycle";

function endpoint(overrides: Partial<Stripe.WebhookEndpoint> = {}) {
  return {
    id: "we_preview",
    url: "https://example-123.convex.site/registration/stripe",
    livemode: false,
    metadata: previewMetadata("feature/exact-branch"),
    ...overrides,
  } as Stripe.WebhookEndpoint;
}

const OWNERS = [
  "evan-taylor/taylored-instruction",
  "taylor-labs-co/taylored-instruction",
];

function pull(
  state: "open" | "closed",
  closedAt: string | null = null,
  repository = PREVIEW_REPOSITORY
) {
  return {
    state,
    closed_at: closedAt,
    head: {
      ref: "feature/exact-branch",
      repo: { full_name: repository },
    },
  };
}

function github(pulls: ReturnType<typeof pull>[], branchStatus = 200) {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(pulls))
    .mockResolvedValueOnce(new Response(null, { status: branchStatus }));
}

describe("preview ownership", () => {
  it("requires exact ownership, test mode and exact Convex webhook URL", () => {
    expect(isOwnedPreview(endpoint())).toBe(true);
    for (const unsafe of [
      endpoint({ livemode: true }),
      endpoint({ metadata: {} }),
      endpoint({
        metadata: { ...previewMetadata("dev"), environment: "development" },
      }),
      ...[
        "other/repo",
        "someone-else/taylored-instruction",
        "taylor-labs-co/other",
        "evan-taylor/taylored-instruction-fork",
      ].map((repository) =>
        endpoint({ metadata: { ...previewMetadata("branch"), repository } })
      ),
      ...[
        "http://example.convex.site/registration/stripe",
        "https://example.convex.site.evil.com/registration/stripe",
        "https://example.convex.site/registration/stripe?x=1",
        "https://example.convex.site/other",
        "https://user@example.convex.site/registration/stripe",
      ].map((url) => endpoint({ url })),
    ]) {
      expect(isOwnedPreview(unsafe)).toBe(false);
    }
    expect(() =>
      assertPreviewTarget(endpoint().url, endpoint({ livemode: true }))
    ).toThrow();
    expect(() => previewMetadata("")).toThrow();
  });

  it("uses exact branch metadata and a new creation epoch after a successful endpoint", () => {
    expect(previewMetadata("feature/ABC").branch).toBe("feature/ABC");
    expect(previewCreationKey("url", "")).toBe(previewCreationKey("url", ""));
    expect(previewCreationKey("url", "old-secret")).not.toBe(
      previewCreationKey("url", "new-secret")
    );
    expect(previewCreationKey("url", "old-secret")).not.toContain("old-secret");
  });
});

describe("GitHub retirement verification", () => {
  it("protects any open PR even if another PR on the branch closed", async () => {
    const request = github([
      pull("closed", "2020-01-01T00:00:00Z"),
      pull("open"),
    ]);
    expect(
      await branchIsRetired("feature/exact-branch", PREVIEW_REPOSITORY, request)
    ).toBe(false);
  });

  it("retires a branch as soon as every PR on it is merged or closed", async () => {
    expect(
      await branchIsRetired(
        "feature/exact-branch",
        PREVIEW_REPOSITORY,
        github([pull("closed", new Date().toISOString())])
      )
    ).toBe(true);
    expect(
      await branchIsRetired(
        "feature/exact-branch",
        PREVIEW_REPOSITORY,
        github([pull("closed", "2020-01-01T00:00:00Z"), pull("closed")])
      )
    ).toBe(true);
  });

  it("retains unknown active branches but retires verified deleted branches", async () => {
    expect(
      await branchIsRetired(
        "feature/exact-branch",
        PREVIEW_REPOSITORY,
        github([])
      )
    ).toBe(false);
    const request = github([], 404);
    expect(
      await branchIsRetired("feature/exact-branch", PREVIEW_REPOSITORY, request)
    ).toBe(true);
    expect(String(request.mock.calls[1][0])).toContain(
      "feature%2Fexact-branch"
    );
  });

  it("fails closed on rate limits and branch lookup errors", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 403 }));
    await expect(
      branchIsRetired("branch", PREVIEW_REPOSITORY, request)
    ).rejects.toThrow();
    await expect(
      branchIsRetired("branch", PREVIEW_REPOSITORY, github([], 500))
    ).rejects.toThrow();
  });

  it("reads every PR page before allowing deletion", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          Array.from({ length: 100 }, () =>
            pull("closed", "2020-01-01T00:00:00Z")
          )
        )
      )
      .mockResolvedValueOnce(Response.json([pull("open")]));
    expect(
      await branchIsRetired("feature/exact-branch", PREVIEW_REPOSITORY, request)
    ).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("safe cleanup", () => {
  function client(current = endpoint()) {
    const retrieve = vi.fn().mockResolvedValue(current);
    const del = vi.fn().mockResolvedValue({ deleted: true });
    return {
      stripe: { webhookEndpoints: { retrieve, del } } as unknown as Stripe,
      retrieve,
      del,
    };
  }

  it("never deletes live, unowned or the branch currently building", async () => {
    const { stripe, del } = client();
    const entries = [
      endpoint(),
      endpoint({ id: "we_live", livemode: true }),
      endpoint({ id: "we_dev", metadata: {} }),
    ];
    expect(
      await cleanupPreviews(
        stripe,
        entries,
        "feature/exact-branch",
        vi.fn().mockResolvedValue(true)
      )
    ).toEqual(entries);
    expect(del).not.toHaveBeenCalled();
  });

  it("verifies all branches before deleting and fails closed on lookup failure", async () => {
    const { stripe, del } = client();
    await expect(
      cleanupPreviews(
        stripe,
        [endpoint()],
        undefined,
        vi.fn().mockRejectedValue(new Error("offline"))
      )
    ).rejects.toThrow();
    expect(del).not.toHaveBeenCalled();
  });

  it("rechecks ownership and open PR status immediately before deletion", async () => {
    const { stripe, del } = client();
    const retired = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    expect(
      await cleanupPreviews(stripe, [endpoint()], undefined, retired)
    ).toHaveLength(1);
    expect(del).not.toHaveBeenCalled();
    const live = client(endpoint({ livemode: true }));
    await cleanupPreviews(
      live.stripe,
      [endpoint()],
      undefined,
      vi.fn().mockResolvedValue(true)
    );
    expect(live.del).not.toHaveBeenCalled();
  });

  it("deletes retired owned endpoints and tolerates concurrent deletion", async () => {
    const { stripe, del } = client();
    const retired = vi.fn().mockResolvedValue(true);
    expect(
      await cleanupPreviews(stripe, [endpoint()], undefined, retired)
    ).toEqual([]);
    del.mockRejectedValue(
      Object.assign(new Error("missing"), { code: "resource_missing" })
    );
    expect(
      await cleanupPreviews(stripe, [endpoint()], undefined, retired)
    ).toEqual([]);
  });
});

describe.each(OWNERS)("while the repository belongs to %s", (current) => {
  const [currentOwner] = current.split("/");

  // Mirrors GitHub: only the current owner's name finds pull requests.
  function hosted(pulls: ReturnType<typeof pull>[], branchStatus = 404) {
    return vi.fn<typeof fetch>((input) => {
      const url = new URL(String(input));
      if (url.pathname === "/repositories/981819105") {
        return Promise.resolve(Response.json({ full_name: current }));
      }
      if (url.pathname === "/repositories/981819105/pulls") {
        const [owner] = url.searchParams.get("head")?.split(":") ?? [];
        return Promise.resolve(
          Response.json(owner === currentOwner ? pulls : [])
        );
      }
      return Promise.resolve(new Response(null, { status: branchStatus }));
    });
  }

  function tagged(repository: string) {
    return endpoint({
      metadata: { ...previewMetadata("feature/exact-branch"), repository },
    });
  }

  function client(stored: Stripe.WebhookEndpoint) {
    const del = vi.fn().mockResolvedValue({ deleted: true });
    const retrieve = vi.fn().mockResolvedValue(stored);
    return {
      stripe: { webhookEndpoints: { retrieve, del } } as unknown as Stripe,
      del,
    };
  }

  it.each(OWNERS)("removes a retired endpoint tagged %s", async (tag) => {
    const { stripe, del } = client(tagged(tag));
    const request = hosted([pull("closed", null, current)], 200);
    expect(
      await cleanupPreviews(
        stripe,
        [tagged(tag)],
        undefined,
        retirementCheck(request)
      )
    ).toEqual([]);
    expect(del).toHaveBeenCalledOnce();
  });

  it.each(OWNERS)(
    "keeps an endpoint tagged %s with an open PR",
    async (tag) => {
      const { stripe, del } = client(tagged(tag));
      const request = hosted([
        pull("closed", null, current),
        pull("open", null, current),
      ]);
      expect(
        await cleanupPreviews(
          stripe,
          [tagged(tag)],
          undefined,
          retirementCheck(request)
        )
      ).toHaveLength(1);
      expect(del).not.toHaveBeenCalled();
    }
  );

  it("looks the owner up once and deletes nothing when that fails", async () => {
    const request = hosted([pull("closed", null, current)]);
    const retired = retirementCheck(request);
    await retired("feature/exact-branch");
    await retired("feature/exact-branch");
    expect(request).toHaveBeenCalledTimes(3);

    const { stripe, del } = client(tagged(current));
    await expect(
      cleanupPreviews(
        stripe,
        [tagged(current)],
        undefined,
        retirementCheck(
          vi
            .fn<typeof fetch>()
            .mockResolvedValue(new Response(null, { status: 403 }))
        )
      )
    ).rejects.toThrow("no cleanup is safe");
    expect(del).not.toHaveBeenCalled();
  });
});

it("refuses to clean up for any other repository owner", async () => {
  await expect(
    currentRepository(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ full_name: "someone-else/taylored-instruction" })
        )
    )
  ).rejects.toThrow("Unexpected repository owner");
});
