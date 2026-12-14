import posthog from "posthog-js";
import { afterEach, expect, it, vi } from "vitest";
import {
  captureVerifiedOtp,
  markOtpVerification,
} from "../../lib/posthog-auth";
import {
  registrationAnalyticsContext,
  trackRegistration,
} from "../../lib/registration-analytics";
import {
  offeringFunnel,
  privateAnalyticsEvent,
  privateAnalyticsProperties,
  registrationProperties,
} from "../../shared/registration/analytics";

vi.mock("posthog-js", () => ({
  default: {
    capture: vi.fn(),
    identify: vi.fn(),
    has_opted_out_capturing: vi.fn(),
    get_distinct_id: vi.fn(() => "browser-id"),
    get_session_id: vi.fn(() => "session-id"),
    get_property: vi.fn(),
  },
}));
afterEach(() => {
  vi.clearAllMocks();
  markOtpVerification(false);
});
it("strips URLs, replay, form data, tokens, errors and SDK super properties on private routes", () => {
  const props = {
    distinct_id: "browser-id",
    $session_id: "session-id",
    order_id: "order-id",
    total_cents: 1200,
    requestKey: "secret",
    $current_url: "https://example.test/registration/payment?key=secret",
    $referrer: "secret",
    $set: { email: "student@example.test" },
    answers: ["private"],
    error: "private",
  };
  expect(privateAnalyticsProperties("registration_submitted", props)).toEqual({
    distinct_id: "browser-id",
    $session_id: "session-id",
    order_id: "order-id",
    total_cents: 1200,
    $process_person_profile: false,
  });
  for (const event of [
    "$snapshot",
    "$autocapture",
    "$pageview",
    "$exception",
    "registration_unreviewed_event",
  ]) {
    expect(privateAnalyticsProperties(event, props)).toBeNull();
  }
});
it("preserves identity linking while excluding person traits on private routes", () => {
  expect(
    privateAnalyticsProperties("$identify", {
      distinct_id: "user",
      $anon_distinct_id: "anonymous",
      $set: { email: "private" },
    })
  ).toEqual({
    distinct_id: "user",
    $anon_distinct_id: "anonymous",
    $process_person_profile: true,
  });
});
it("rejects arbitrary property payloads and non-finite amounts", () => {
  expect(
    registrationProperties({
      total_cents: Number.NaN,
      attendee_count: Number.POSITIVE_INFINITY,
      order_id: "x".repeat(201),
      status: { email: "private" },
      has_coupon: true,
    })
  ).toEqual({ has_coupon: true });
});
it("identifies before recording a verified OTP and records it only once", () => {
  markOtpVerification(true);
  captureVerifiedOtp("verified-user");
  captureVerifiedOtp("verified-user");
  expect(posthog.identify).toHaveBeenCalledWith("verified-user");
  expect(posthog.capture).toHaveBeenCalledTimes(1);
  expect(vi.mocked(posthog.identify).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(posthog.capture).mock.invocationCallOrder[0]
  );
});
it("propagates browser identity and respects opt-out", () => {
  expect(registrationAnalyticsContext()).toEqual({
    distinctId: "browser-id",
    sessionId: "session-id",
  });
  vi.mocked(posthog.has_opted_out_capturing).mockReturnValueOnce(true);
  expect(registrationAnalyticsContext()).toBeUndefined();
});
it("hands the remembered email click to checkout", () => {
  const remembered: Record<string, string | number> = {
    email_campaign: "cert_reminder_30d",
    email_send: "job123",
    email_clicked_at: Date.now(),
  };
  vi.mocked(posthog.get_property).mockImplementation((key) => remembered[key]);
  expect(registrationAnalyticsContext()).toEqual({
    distinctId: "browser-id",
    sessionId: "session-id",
    emailCampaign: "cert_reminder_30d",
    emailSend: "job123",
  });
  vi.mocked(posthog.get_property).mockReset();
});
it("never lets a capture failure interrupt registration", () => {
  vi.mocked(posthog.capture).mockImplementationOnce(() => {
    throw new Error("offline");
  });
  expect(() => trackRegistration("registration_submitted")).not.toThrow();
});

it("removes top-level person mutation fields from the SDK envelope", () => {
  const event = privateAnalyticsEvent({
    uuid: "event-id",
    event: "$identify",
    properties: { distinct_id: "user", $anon_distinct_id: "anonymous" },
    $set: { email: "private" },
    $set_once: { $initial_current_url: "https://example.test?key=secret" },
    $unset: ["email"],
  });
  expect(event?.uuid).toBe("event-id");
  expect(event).not.toHaveProperty("$set");
  expect(event).not.toHaveProperty("$set_once");
  expect(event).not.toHaveProperty("$unset");
});

it("preserves the SDK transport token and version metadata while removing private context", () => {
  const event = privateAnalyticsEvent({
    uuid: "event-id",
    event: "registration_offering_viewed",
    properties: {
      token: "phc_public-project-token",
      $lib: "web",
      $lib_version: "1.438.23",
      $lib_custom_api_host: "/ingest",
      $current_url: "https://example.test?key=secret",
    },
  });
  expect(event?.properties).toMatchObject({
    token: "phc_public-project-token",
    $lib: "web",
    $lib_version: "1.438.23",
    $lib_custom_api_host: "/ingest",
  });
  expect(event?.properties).not.toHaveProperty("$current_url");
});

it("describes an offering for the funnel without purchaser data", () => {
  const offering = {
    slug: "bls-provider",
    code: "bls-0114",
    delivery: "scheduled",
    state: "open",
    available: 4,
    config: { tuition: 8500 },
  };
  expect(offeringFunnel(offering, false)).toEqual({
    course_slug: "bls-provider",
    session_code: "bls-0114",
    offering_type: "scheduled",
    price_cents: 8500,
    registration_path: "paid",
  });
  expect(
    offeringFunnel({ ...offering, available: 0 }, false).registration_path
  ).toBe("waitlist");
  expect(
    offeringFunnel({ ...offering, available: 0 }, true).registration_path
  ).toBe("waitlist_offer");
});

it("keeps funnel properties and Stripe error codes through the allowlist", () => {
  expect(
    registrationProperties({
      course_slug: "bls-provider",
      session_code: "bls-0114",
      offering_type: "scheduled",
      price_cents: 8500,
      registration_path: "paid",
      error_code: "card_declined",
      attendee_count: 2,
      has_coupon: true,
      coupon: "SPRING",
      purchaser: "student@example.test",
      error: "Your card was declined.",
    })
  ).toEqual({
    course_slug: "bls-provider",
    session_code: "bls-0114",
    offering_type: "scheduled",
    price_cents: 8500,
    registration_path: "paid",
    error_code: "card_declined",
    attendee_count: 2,
    has_coupon: true,
  });
});
