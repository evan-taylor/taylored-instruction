import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

const STATIC_DIR = "_next/static";
export const KEPT_FILES = `${STATIC_DIR}/kept-files.json`;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** No segment may start with a dot, so a listed path cannot leave the folder. */
const STATIC_PATH = /^_next\/static(?:\/[\w-][\w.-]*)+$/;

/** Each path, with when a deploy replaced it, or null while it is current. */
const keptFiles = z.record(
  z.string().regex(STATIC_PATH),
  z.number().nullable()
);

const download = async (url: URL, signal: AbortSignal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`${url.pathname} returned ${response.status}`);
  }
  return response;
};

/**
 * Cloudflare serves only the files of the newest deploy, but a tab opened
 * before it still asks for the old ones. This copies them from the live site
 * into the new build until a week after they were replaced.
 *
 * It never stops a deploy: one may be needed to repair the live site.
 */
export const keepOpenTabsWorking = async (
  origin: string,
  clientDir: string
) => {
  const entries = await readdir(join(clientDir, STATIC_DIR), {
    recursive: true,
    withFileTypes: true,
  });
  const current = entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name).slice(join(clientDir, "/").length)
    );
  const now = Date.now();
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const warnings: string[] = [];
  let live: z.infer<typeof keptFiles> = {};
  try {
    const response = await download(
      new URL(`/${KEPT_FILES}?at=${now}`, origin),
      signal
    );
    live = keptFiles.parse(await response.json());
  } catch (error) {
    warnings.push(`No list of files on the live site: ${String(error)}`);
  }

  const replaced = Object.entries(live)
    .map(([path, replacedAt]) => [path, replacedAt ?? now] as const)
    .filter(
      ([path, replacedAt]) =>
        now - replacedAt < KEEP_MS && !existsSync(join(clientDir, path))
    );
  const copies = await Promise.allSettled(
    replaced.map(async ([path]) => {
      const response = await download(new URL(`/${path}`, origin), signal);
      const body = new Uint8Array(await response.arrayBuffer());
      const target = join(clientDir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, body);
    })
  );
  const kept = replaced.filter(
    (_, index) => copies.at(index)?.status === "fulfilled"
  );
  if (kept.length < replaced.length) {
    warnings.push(
      `${replaced.length - kept.length} of ${replaced.length} older files could not be copied`
    );
  }

  await writeFile(
    join(clientDir, KEPT_FILES),
    JSON.stringify(
      Object.fromEntries([...current.map((path) => [path, null]), ...kept])
    )
  );
  for (const warning of warnings) {
    process.stdout.write(`::warning title=Open tabs may break::${warning}\n`);
  }
  process.stdout.write(
    `Kept ${kept.length} older files beside ${current.length} new ones.\n`
  );
};
