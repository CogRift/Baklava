import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleWebEntry } from "../tools/build-web-entry.mjs";

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "baklava-web-builder-"));
  await mkdir(join(root, "web", "fragments"), { recursive: true });
  return root;
}

test("assembles the host document deterministically from local HTML fragments", async () => {
  const root = await createFixture();
  try {
    await writeFile(join(root, "web", "index.html"), [
      "<!doctype html>",
      "<html><body>",
      "<!-- @include fragments/first.html -->",
      "<!-- @include fragments/shell.html -->",
      '<script type="module" src="/runtime/host-entry.js"></script>',
      "</body></html>",
      ""
    ].join("\n"));
    await writeFile(join(root, "web", "fragments", "first.html"), '<section id="boot">Boot</section>\n');
    await writeFile(join(root, "web", "fragments", "shell.html"), '<main id="desktop"></main>\n');

    const first = await assembleWebEntry({ root, outputPath: join(root, "out", "first.html") });
    const second = await assembleWebEntry({ root, outputPath: join(root, "out", "second.html") });
    const html = await readFile(join(root, "out", "first.html"), "utf8");
    const repeated = await readFile(join(root, "out", "second.html"), "utf8");

    assert.equal(first.sha256, second.sha256);
    assert.equal(html, repeated);
    assert.equal(first.includeCount, 2);
    assert.match(html, /<section id="boot">Boot<\/section>/);
    assert.match(html, /<main id="desktop"><\/main>/);
    assert.doesNotMatch(html, /@include/);
    assert.equal((html.match(/<script\b/g) || []).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects an include that escapes the owned fragment directory", async () => {
  const root = await createFixture();
  try {
    await writeFile(join(root, "web", "index.html"), '<!-- @include ../secrets.html -->\n');
    await writeFile(join(root, "secrets.html"), "not part of the web source");
    await assert.rejects(
      assembleWebEntry({ root, outputPath: join(root, "out.html") }),
      /escapes web\/fragments/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects cyclic fragment composition", async () => {
  const root = await createFixture();
  try {
    await writeFile(join(root, "web", "index.html"), '<!-- @include fragments/a.html -->\n');
    await writeFile(join(root, "web", "fragments", "a.html"), '<!-- @include b.html -->\n');
    await writeFile(join(root, "web", "fragments", "b.html"), '<!-- @include a.html -->\n');
    await assert.rejects(
      assembleWebEntry({ root, outputPath: join(root, "out.html") }),
      /Cyclic HTML include/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects duplicate DOM ids and inline scripts in assembled documents", async () => {
  const root = await createFixture();
  try {
    await writeFile(join(root, "web", "fragments", "surface.html"), '<section id="duplicate"></section>\n');
    await writeFile(join(root, "web", "index.html"), [
      "<!doctype html><html><body>",
      "<!-- @include fragments/surface.html -->",
      "<div id='duplicate'></div>",
      "</body></html>",
      ""
    ].join("\n"));
    await assert.rejects(
      assembleWebEntry({ root, outputPath: join(root, "out.html") }),
      /Duplicate DOM id/
    );

    await writeFile(join(root, "web", "index.html"), [
      "<!doctype html><html><body>",
      "<!-- @include fragments/surface.html -->",
      "<script>alert(1)</script>",
      "</body></html>",
      ""
    ].join("\n"));
    await assert.rejects(
      assembleWebEntry({ root, outputPath: join(root, "out.html") }),
      /Inline executable scripts/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("source entrypoint remains a small include manifest, not assembled markup", async () => {
  const source = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(source.split("\n").length < 40);
  assert.match(source, /@include fragments\/first-boot\.html/);
  assert.match(source, /@include fragments\/runtime-notice\.html/);
  assert.doesNotMatch(source, /id="first-boot-screen"|id="runtime-notice"/);
});
