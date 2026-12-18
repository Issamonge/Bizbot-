/**
 * Regenerates the embedded-SPA data modules from the Vite build in `dist/`.
 *
 * Why: the deployment serves its own frontend over HTTP (see
 * src/convex/http.ts). The Convex bundler only configures esbuild loaders
 * for code files, so `?raw` imports of .html/.css/.svg don't work, and a
 * single module holding the whole bundle exceeds Convex's per-module size
 * limit. So this script emits:
 *
 *   - one tiny module per dist file under src/convex/embedded/
 *     (content stored base64-encoded: no escaping issues, no odd loaders)
 *   - src/convex/embedded/index.generated.ts wiring them into
 *     distRoot / distAssets maps
 *
 * Regenerate with: bun scripts/embed-dist.mjs   (run `bun run build` first)
 *
 * Served roots:
 *   https://<deployment>.convex.site/   and   https://<deployment>.convex.cloud/
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const distDir = path.resolve("dist");
const outDir = path.resolve("src/convex/embedded");
const indexOut = path.join(outDir, "index.generated.ts");

// Netlify-specific metadata we don't need to serve.
const SKIP_ROOT = new Set(["_redirects"]);

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => e.name);
}

function slugFor(name) {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s.length > 0 ? s : "file";
}

const rootNames = (await listFiles(distDir)).filter((n) => !SKIP_ROOT.has(n));
const assetNames = await listFiles(path.join(distDir, "assets"));

// Wipe previous generated modules so stale files never linger.
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const imports = [];
const rootEntries = [];
const assetEntries = [];
const usedSlugs = new Set();
let totalBytes = 0;

async function emit(relPath) {
  const buf = await readFile(path.join(distDir, relPath));
  totalBytes += buf.length;
  let slug = `${relPath.includes("/") ? "a" : "f"}_${slugFor(relPath)}`;
  while (usedSlugs.has(slug)) slug = `${slug}_x`;
  usedSlugs.add(slug);

  const modFile = `${slug}.generated.ts`;
  const b64 = buf.toString("base64");
  const source = `/* eslint-disable */
/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: bun scripts/embed-dist.mjs
 *
 * Embedded copy of dist/${relPath} (base64 of the exact file bytes).
 */
export const body: string =
  "${b64}";
`;
  await writeFile(path.join(outDir, modFile), source, "utf8");

  const varName = `m_${slug}`;
  imports.push(
    `import { body as ${varName} } from "./${slug}.generated";\nimport { fromB64 as d_${slug} } from "../embeddedB64";`,
  );
  return { varName, dec: `d_${slug}`, relPath };
}

for (const name of rootNames) {
  const { varName, dec } = await emit(name);
  rootEntries.push(`  ${JSON.stringify(name)}: ${dec}(${varName}),`);
}
for (const name of assetNames) {
  const { varName, dec } = await emit(`assets/${name}`);
  assetEntries.push(`  ${JSON.stringify(name)}: ${dec}(${varName}),`);
}

const indexSource = `/* eslint-disable */
/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: bun scripts/embed-dist.mjs   (after \`bun run build\`)
 *
 * Wires the per-file embedded modules (./f_*.generated.ts, ./a_*.generated.ts)
 * into the distRoot / distAssets maps consumed by ../distFiles.generated.ts.
 */
${imports.join("\n")}

export const distRoot: Record<string, string> = {
${rootEntries.join("\n")}
};

export const distAssets: Record<string, string> = {
${assetEntries.join("\n")}
};
`;
await writeFile(indexOut, indexSource, "utf8");

console.log(
  `embed-dist: ${rootNames.length} root files + ${assetNames.length} assets, ` +
    `${(totalBytes / 1024).toFixed(0)} KB embedded into ${usedSlugs.size + 1} modules`,
);
