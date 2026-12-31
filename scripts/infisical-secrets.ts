import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

const API = "https://app.infisical.com/api";
// "Taylored Instruction Deploy", which holds nothing but these two folders.
const PROJECT_ID = "c9eb0d88-a86a-4368-875b-476c43fc69fd";
const FOLDERS = ["/build", "/ci"];
const ATTEMPTS = 3;

const {
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken,
  ACTIONS_ID_TOKEN_REQUEST_URL: requestUrl,
  GITHUB_OUTPUT: outputFile,
  INFISICAL_MACHINE_IDENTITY_ID: identityId,
} = process.env;

if (!identityId) {
  throw new Error(
    "Add the variable INFISICAL_MACHINE_IDENTITY_ID to the Production environment on GitHub"
  );
}
if (!(requestToken && requestUrl && outputFile)) {
  throw new Error("Run this in a GitHub Actions job with id-token: write");
}

/** Retries outages only. Every request here is safe to repeat. */
async function request<T>(
  label: string,
  url: string,
  init: RequestInit,
  attempt = 1
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (response?.ok) {
    return response.json();
  }
  const temporary =
    !response || response.status === 429 || response.status >= 500;
  if (temporary && attempt < ATTEMPTS) {
    await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    return request(label, url, init, attempt + 1);
  }
  const body = await response?.json().catch(() => null);
  throw new Error(
    `${label} failed: ${response?.status ?? "no response"} ${body?.message ?? ""}`.trim()
  );
}

const { value: jwt } = await request<{ value: string }>(
  "GitHub identity token",
  requestUrl,
  { headers: { Authorization: `Bearer ${requestToken}` } }
);
const { accessToken } = await request<{ accessToken: string }>(
  "Infisical login",
  `${API}/v1/auth/oidc-auth/login`,
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identityId, jwt }),
  }
);

const folders = await Promise.all(
  FOLDERS.map((secretPath) =>
    request<{ secrets: { secretKey: string; secretValue: string }[] }>(
      `Reading prod ${secretPath}`,
      `${API}/v4/secrets?${new URLSearchParams({
        projectId: PROJECT_ID,
        environment: "prod",
        secretPath,
        includeImports: "false",
      })}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    )
  )
);
const secrets = folders
  .flatMap((folder) => folder.secrets)
  .filter((secret) => secret.secretValue);

// The logs are public. GitHub hides only the values it is told about, and it
// reads these commands before the outputs exist for a later step to print.
for (const { secretValue } of secrets) {
  const escaped = secretValue
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
  process.stdout.write(`::add-mask::${escaped}\n`);
}
// Outputs, not the job environment, so each step gets only what it names.
for (const { secretKey, secretValue } of secrets) {
  const end = randomUUID();
  appendFileSync(outputFile, `${secretKey}<<${end}\n${secretValue}\n${end}\n`);
}
process.stdout.write(
  `Read ${secrets.map((secret) => secret.secretKey).join(", ")}.\n`
);
