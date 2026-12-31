import { execFileSync } from "node:child_process";
import { prepareRegistrationBackend } from "./registration-backend";

const target = process.env.VERCEL_ENV;
if (!(target === "preview" || target === "production")) {
  throw new Error("Run build:vercel through convex deploy on Vercel");
}
const origin = await prepareRegistrationBackend({
  target,
  siteUrl:
    target === "preview"
      ? `https://${process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL}`
      : process.env.NEXT_PUBLIC_BASE_URL,
  branch: process.env.VERCEL_GIT_COMMIT_REF,
});
execFileSync("bun", ["run", "build"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_BASE_URL: origin },
});
