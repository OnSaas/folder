import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("folder logo", () => {
  it("renders the aniterial folder glyph filling a rounded container", () => {
    const logo = read("../components/Logo.vue");
    assert.match(logo, /mizorewww\/aniterial/);
    assert.match(logo, /overflow-hidden/);
    assert.match(logo, /rounded-(lg|xl)/);
    assert.match(logo, /aspect-ratio: 23\.2 \/ 19\.4/);
    assert.match(logo, /viewBox="0\.4 1\.9 23\.2 19\.4"/);
    assert.match(logo, /#F57C00/);
    assert.match(logo, /#FFC107/);
    // No theme-colour tile behind a shrunken glyph.
    assert.doesNotMatch(logo, /bg-\(--folder-primary\)/);
    assert.doesNotMatch(logo, /assets\/icons\/logo\.svg/);
  });

  it("animates on load and hover, respecting reduced motion", () => {
    const logo = read("../components/Logo.vue");
    assert.match(logo, /\.folder-logo:hover \.body/);
    assert.match(logo, /folder-logo-bounce-again/);
    assert.match(logo, /prefers-reduced-motion: reduce/);
  });

  it("uses the same mark on the login card", () => {
    const card = read("../components/auth/Card.vue");
    assert.match(card, /<Logo size="lg" \/>/);
    assert.doesNotMatch(card, /logo(-dark)?\.png/);
  });

  it("ships favicon, apple-touch and PWA icons with no old assets left", () => {
    const config = read("../../nuxt.config.ts");
    for (const href of [
      "/favicon.svg",
      "/favicon-32.png",
      "/favicon-16.png",
      "/favicon.ico",
      "/apple-touch-icon.png",
      "/manifest.webmanifest",
    ]) {
      assert.match(config, new RegExp(href.replaceAll(".", "\\.")));
      assert.equal(existsSync(new URL(`../../public${href}`, import.meta.url)), true, href);
    }
    for (const gone of [
      "../../public/logo.png",
      "../../public/logo-dark.png",
      "../../public/logo-mark.png",
      "../../public/favicon-16-dark.png",
      "../../public/favicon-32-dark.png",
      "../assets/icons/logo.svg",
    ]) {
      assert.equal(existsSync(new URL(gone, import.meta.url)), false, gone);
    }
    const manifest = JSON.parse(read("../../public/manifest.webmanifest"));
    assert.deepEqual(
      manifest.icons.map((icon: { sizes: string }) => icon.sizes),
      ["192x192", "512x512"]
    );
    const favicon = read("../../public/favicon.svg");
    assert.match(favicon, /mizorewww\/aniterial/);
    assert.doesNotMatch(favicon, /#C43D10|#FF7847/);
  });
});
