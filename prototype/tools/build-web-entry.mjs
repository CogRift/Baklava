#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function isInside(parent, candidate) {
  const path = relative(parent, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

/**
 * Assemble the browser document from local source fragments.
 *
 * Includes are intentionally restricted to web/fragments. Expansion is
 * recursive, cycle-safe and deterministic; the browser receives one HTML
 * document and never fetches fragments at runtime.
 */
export async function assembleWebEntry({
  root = projectRoot,
  outputPath = resolve(root, ".build/web/index.html")
} = {}) {
  const webRoot = resolve(root, "web");
  const fragmentsRoot = resolve(webRoot, "fragments");
  const entryPath = resolve(webRoot, "index.html");
  const includePattern = /<!--\s*@include\s+([^\s]+)\s*-->/g;
  let includeCount = 0;

  async function expand(source, sourcePath, ancestry) {
    const matches = [...source.matchAll(includePattern)];
    if (matches.length === 0) return source;

    let result = "";
    let cursor = 0;
    for (const match of matches) {
      result += source.slice(cursor, match.index);
      const requestedPath = match[1];
      const includePath = resolve(dirname(sourcePath), requestedPath);
      if (!isInside(fragmentsRoot, includePath)) {
        throw new Error(`HTML include escapes web/fragments: ${requestedPath}`);
      }
      if (ancestry.includes(includePath)) {
        throw new Error(`Cyclic HTML include: ${[...ancestry, includePath].map(path => relative(webRoot, path)).join(" -> ")}`);
      }

      const child = await readFile(includePath, "utf8");
      result += await expand(child.replace(/\r\n?/g, "\n"), includePath, [...ancestry, includePath]);
      includeCount += 1;
      cursor = match.index + match[0].length;
    }
    return result + source.slice(cursor);
  }

  const template = (await readFile(entryPath, "utf8")).replace(/\r\n?/g, "\n");
  const html = (await expand(template, entryPath, [entryPath])).trimEnd() + "\n";

  if (includeCount === 0) {
    throw new Error("Browser entrypoint has no HTML fragment includes.");
  }
  if (/<!--\s*@include\s+/.test(html)) {
    throw new Error("Unresolved HTML include directive remains in assembled output.");
  }

  const ids = [...html.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/g)]
    .map(match => match[1] || match[2] || match[3]);
  const seenIds = new Set();
  const duplicates = new Set();
  for (const id of ids) {
    if (seenIds.has(id)) duplicates.add(id);
    seenIds.add(id);
  }
  if (duplicates.size) {
    throw new Error(`Duplicate DOM id(s) in assembled entrypoint: ${[...duplicates].join(", ")}`);
  }

  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\bsrc\s*=\s*["'][^"']+["']/i.test(match[1])) {
      throw new Error("Inline executable scripts are not allowed in the assembled host document.");
    }
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, html, "utf8");
  return {
    outputPath,
    bytes: Buffer.byteLength(html),
    lines: html.split("\n").length - 1,
    includeCount,
    sha256: createHash("sha256").update(html).digest("hex")
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await assembleWebEntry();
  console.log(`Assembled ${result.outputPath}`);
  console.log(`${result.includeCount} includes · ${result.lines} lines · ${result.bytes} bytes · sha256 ${result.sha256}`);
}
