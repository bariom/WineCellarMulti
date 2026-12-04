// node --test scripts/blog/  (npm run test:blog)
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { inline, renderMarkdown } from "./markdown.mjs";
import { loadPosts, readPost } from "./posts.mjs";

const fields = (extra = "") => `---
title: Una cena di Barolo con gli amici
description: Tre annate di Barolo aperte la stessa sera: cosa abbiamo imparato su tannini, ossigeno e tempi di servizio, bottiglia dopo bottiglia.
date: 2026-11-20
${extra}---
`;

test("headings open sections and text is escaped", () => {
  const html = renderMarkdown("Un'introduzione.\n\n## Il primo vino\n\nTannini <b>fitti</b> & frutto.\n\n### Nel bicchiere\n\n- uno\n- due");
  assert.equal(html, "<section><p>Un&#039;introduzione.</p></section><section><h2>Il primo vino</h2><p>Tannini &lt;b&gt;fitti&lt;/b&gt; &amp; frutto.</p><h3>Nel bicchiere</h3><ul><li>uno</li><li>due</li></ul></section>");
});

test("links, emphasis, quotes and images", () => {
  assert.equal(inline("**Barolo** e *Barbaresco*"), "<strong>Barolo</strong> e <em>Barbaresco</em>");
  assert.equal(inline("[guida](/it/guide/)"), '<a href="/it/guide/">guida</a>');
  assert.equal(inline("[fonte](https://example.com/a?b=1&c=2)"), '<a href="https://example.com/a?b=1&amp;c=2" rel="noopener" target="_blank">fonte</a>');
  assert.match(renderMarkdown("> Il vino è memoria."), /<blockquote><p>Il vino è memoria.<\/p><\/blockquote>/);
  assert.match(renderMarkdown("![Tre bottiglie sul tavolo](/blog/barolo.jpg)"), /<img src="\/blog\/barolo.jpg" alt="Tre bottiglie sul tavolo"/);
});

test("unsafe links and images are refused", () => {
  assert.equal(inline("[scrivimi](mailto:info@vinaris.app)"), '<a href="mailto:info@vinaris.app">scrivimi</a>');
  assert.throws(() => inline("[x](mailto:javascript:alert(1))"), /Link not allowed/);
  assert.throws(() => inline("[x](javascript:alert(1))"), /Link not allowed/);
  assert.throws(() => inline("[x](//evil.example)"), /Link not allowed/);
  assert.throws(() => renderMarkdown("![](/blog/a.jpg)"), /needs a description/);
  assert.throws(() => renderMarkdown("![Foto](https://example.com/a.jpg)"), /public\/blog/);
  assert.throws(() => renderMarkdown("# Titolo"), /Use ##/);
});

test("a post needs its fields, and drafts or future dates wait", () => {
  const post = readPost("it", "cena-di-barolo.md", `${fields()}Testo.\n`, { today: "2026-12-04" });
  assert.equal(post.slug, "cena-di-barolo");
  assert.equal(post.updated, "2026-11-20");
  assert.equal(post.draft, false);
  assert.equal(post.scheduled, false);
  assert.equal(readPost("it", "a.md", `${fields("draft: true\n")}Testo.`, { today: "2026-12-04" }).draft, true);
  assert.equal(readPost("it", "a.md", `${fields()}Testo.`, { today: "2026-11-01" }).scheduled, true);
  assert.throws(() => readPost("it", "Cena.md", `${fields()}Testo.`, { today: "2026-12-04" }), /lowercase/);
  assert.throws(() => readPost("it", "a.md", "Testo senza campi", { today: "2026-12-04" }), /between two "---"/);
  assert.throws(() => readPost("it", "a.md", `${fields("author: qualcuno\n")}Testo.`, { today: "2026-12-04" }), /unknown field/);
  assert.throws(() => readPost("it", "a.md", `${fields("updated: 2026-01-01\n")}Testo.`, { today: "2026-12-04" }), /not before date/);
  // A placeholder for the author keeps the post a draft.
  assert.throws(() => readPost("it", "a.md", `${fields()}Ho aperto [DA COMPLETARE: quale annata].`, { today: "2026-12-04" }), /still to be filled in/);
  assert.equal(readPost("it", "a.md", `${fields("draft: true\n")}Ho aperto [DA VERIFICARE: anno].`, { today: "2026-12-04" }).draft, true);
});

test("translations must point at each other; a draft translation is left out", async () => {
  const root = await mkdtemp(join(tmpdir(), "vinaris-blog-"));
  try {
    await mkdir(join(root, "it"));
    await mkdir(join(root, "en"));
    await writeFile(join(root, "it", "cena-di-barolo.md"), `${fields("translation: barolo-dinner\n")}Testo.`);
    await writeFile(join(root, "en", "barolo-dinner.md"), `---\ntitle: A Barolo dinner with friends\ndescription: Three Barolo vintages opened on the same evening: what we learned about tannins, air and serving times, bottle after bottle.\ndate: 2026-11-20\ntranslation: cena-di-barolo\ndraft: true\n---\nText.`);
    const base = pathToFileURL(`${root}/`);
    const { posts, skipped } = await loadPosts(base, { today: "2026-12-04" });
    assert.deepEqual(posts.it.map((post) => post.slug), ["cena-di-barolo"]);
    assert.equal(posts.it[0].translation, "");
    assert.equal(skipped.length, 1);
    await writeFile(join(root, "en", "barolo-dinner.md"), `---\ntitle: A Barolo dinner with friends\ndescription: Three Barolo vintages opened on the same evening: what we learned about tannins, air and serving times, bottle after bottle.\ndate: 2026-11-20\ntranslation: something-else\n---\nText.`);
    await assert.rejects(loadPosts(base, { today: "2026-12-04" }), /must name "cena-di-barolo"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
