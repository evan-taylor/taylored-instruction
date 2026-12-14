/** Query keys a coupon link may carry; `coupon` wins when both are present. */
const COUPON_PARAMS = ["coupon", "code"] as const;

/** Coupon codes are stored uppercase, so links and typing compare the same way. */
export function normalizeCouponCode(value: string) {
  return value.trim().toUpperCase();
}

/** The coupon a registration URL's query string carries, or "" when it has none. */
export function couponFromSearch(search: string) {
  const params = new URLSearchParams(search);
  for (const key of COUPON_PARAMS) {
    const code = normalizeCouponCode(params.get(key) ?? "");
    if (code) {
      return code;
    }
  }
  return "";
}

/** Adds `?coupon=` to a registration link, absolute or site-relative. */
export function withCoupon(href: string, coupon: string) {
  const code = normalizeCouponCode(coupon);
  if (!code) {
    return href;
  }
  const [path, hash] = href.split("#", 2);
  const joiner = path.includes("?") ? "&" : "?";
  const linked = `${path}${joiner}coupon=${encodeURIComponent(code)}`;
  return hash === undefined ? linked : `${linked}#${hash}`;
}
