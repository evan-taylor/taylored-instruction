import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KEPT_FILES, keepOpenTabsWorking } from "@/scripts/keep-open-tabs";

const ORIGIN = "https://example.test";
const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 2);
const SHARED = "_next/static/chunks/shared.js";
const chunk = (name: string) => `_next/static/chunks/${name}.js`;

let root = "";
let output = "";
/** The folder the fake live site serves, or null while it is down. */
let live: string | null = null;

const build = (name: string, files: Record<string, string>) => {
  const dir = join(root, name);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
};
const deploy = async (name: string) => {
  const dir = build(name, { [chunk(name)]: name, [SHARED]: "shared" });
  await keepOpenTabsWorking(ORIGIN, dir);
  live = dir;
  return dir;
};
const read = (dir: string, path: string) => {
  try {
    return readFileSync(join(dir, path), "utf8");
  } catch {
    return null;
  }
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "keep-open-tabs-"));
  output = "";
  live = null;
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    output += text;
    return true;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: URL) => {
      if (live === null) {
        return Promise.reject(new Error("offline"));
      }
      const body = read(live, url.pathname.slice(1));
      return Promise.resolve(
        new Response(body, { status: body === null ? 404 : 200 })
      );
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

it("carries replaced files through several deploys", async () => {
  await deploy("one");
  await deploy("two");
  const dir = await deploy("three");

  expect(read(dir, chunk("one"))).toBe("one");
  expect(read(dir, chunk("two"))).toBe("two");
  expect(read(dir, chunk("three"))).toBe("three");
  expect(output).toContain("Kept 2 older files beside 2 new ones.");
});

it("counts the week from when a file was replaced, not when it was built", async () => {
  await deploy("one");
  vi.setSystemTime(START + 30 * DAY_MS);
  const second = await deploy("two");
  expect(read(second, chunk("one"))).toBe("one");

  vi.setSystemTime(START + 36 * DAY_MS);
  expect(read(await deploy("three"), chunk("one"))).toBe("one");

  vi.setSystemTime(START + 37 * DAY_MS);
  const last = await deploy("four");
  expect(read(last, chunk("one"))).toBeNull();
  expect(read(last, chunk("two"))).toBe("two");
});

it("never replaces a file of the new build", async () => {
  await deploy("one");
  writeFileSync(join(live ?? "", SHARED), "changed on the live site");

  expect(read(await deploy("two"), SHARED)).toBe("shared");
});

it.each([
  "../../worker.js",
  "_next/static/../../index.html",
  "_next/static//etc/passwd",
  "_headers",
])("ignores a live list that names %s", async (path) => {
  live = build("live", { [KEPT_FILES]: JSON.stringify({ [path]: null }) });
  await deploy("one");

  expect(fetch).toHaveBeenCalledOnce();
  expect(output).toContain("::warning");
});

it("still deploys, with a warning, when the live site is down", async () => {
  const dir = await deploy("one");

  expect(output).toContain("::warning title=Open tabs may break::");
  expect(JSON.parse(read(dir, KEPT_FILES) ?? "")).toEqual({
    [chunk("one")]: null,
    [SHARED]: null,
  });
});

it("leaves out a file it could not copy", async () => {
  const first = await deploy("one");
  rmSync(join(first, chunk("one")));
  const dir = await deploy("two");

  expect(output).toContain("1 of 1 older files could not be copied");
  expect(read(dir, KEPT_FILES)).not.toContain(chunk("one"));
});
