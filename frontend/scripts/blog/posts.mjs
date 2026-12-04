// Blog posts live in frontend/content/blog/<locale>/<slug>.md: a few fields between
// "---" lines, then the article in Markdown. See docs/BLOG.md.
import { readdir, readFile } from "node:fs/promises";
import { renderMarkdown, wordCount } from "./markdown.mjs";

const LOCALES = ["it", "en"];
const FIELDS = new Set(["title", "description", "date", "updated", "translation", "image", "category", "draft"]);

export function parseFrontMatter(source, where) {
  const match = source.replace(/^﻿/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error(`${where}: start with the fields between two "---" lines (see docs/BLOG.md).`);
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const pair = line.match(/^([a-z]+):\s*(.*)$/);
    if (!pair) throw new Error(`${where}: cannot read the field line "${line}".`);
    const [, key, raw] = pair;
    if (!FIELDS.has(key)) throw new Error(`${where}: unknown field "${key}". Known: ${[...FIELDS].join(", ")}.`);
    fields[key] = raw.trim().replace(/^"(.*)"$/, "$1");
  }
  return { fields, body: match[2] };
}

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

export function readPost(locale, file, source, { today }) {
  const where = `content/blog/${locale}/${file}`;
  const slug = file.replace(/\.md$/, "");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`${where}: use lowercase words joined by hyphens in the file name.`);
  const { fields, body } = parseFrontMatter(source, where);
  for (const key of ["title", "description", "date"]) {
    if (!fields[key]) throw new Error(`${where}: the "${key}" field is required.`);
  }
  if (!isDate(fields.date)) throw new Error(`${where}: date must be YYYY-MM-DD.`);
  if (fields.updated && (!isDate(fields.updated) || fields.updated < fields.date)) {
    throw new Error(`${where}: updated must be YYYY-MM-DD, not before date.`);
  }
  if (fields.image && !/^\/(og|blog)\/[\w./-]+\.(jpe?g|png|webp)$/i.test(fields.image)) {
    throw new Error(`${where}: image must be a file in public/og/ or public/blog/.`);
  }
  if (fields.draft && !["true", "false"].includes(fields.draft)) throw new Error(`${where}: draft is true or false.`);
  const draft = fields.draft === "true";
  // Notes left for the author by a draft or an AI prompt must never go online.
  const placeholder = body.match(/\[(?:DA COMPLETARE|DA VERIFICARE|TO COMPLETE|TO CHECK)[^\]]*\]/i);
  if (placeholder && !draft) {
    throw new Error(`${where}: "${placeholder[0].slice(0, 60)}" is still to be filled in; complete it or keep draft: true.`);
  }
  // A post dated in the future waits for its day, like a scheduled publication.
  const scheduled = fields.date > today;
  const html = renderMarkdown(body);
  if (!html) throw new Error(`${where}: the article has no text.`);
  return {
    locale,
    slug,
    title: fields.title,
    description: fields.description,
    date: fields.date,
    updated: fields.updated || fields.date,
    translation: fields.translation || "",
    image: fields.image || "",
    category: fields.category || "",
    draft,
    scheduled,
    html,
    minutes: Math.max(1, Math.round(wordCount(body) / 220)),
    source: where,
  };
}

/** Every published post, newest first, per locale; drafts and future posts left out. */
export async function loadPosts(contentRoot, { today }) {
  const posts = { it: [], en: [] };
  const skipped = [];
  for (const locale of LOCALES) {
    let files = [];
    try {
      files = (await readdir(new URL(`${locale}/`, contentRoot))).filter((file) => file.endsWith(".md"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    for (const file of files.sort()) {
      const post = readPost(locale, file, await readFile(new URL(`${locale}/${file}`, contentRoot), "utf8"), { today });
      if (post.draft || post.scheduled) skipped.push(post);
      else posts[locale].push(post);
    }
    posts[locale].sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  }
  // A translation link must point to a published post that links back.
  for (const locale of LOCALES) {
    const other = locale === "it" ? "en" : "it";
    for (const post of posts[locale]) {
      if (!post.translation) continue;
      const pair = posts[other].find((item) => item.slug === post.translation);
      if (!pair) {
        // Its translation is still a draft: publish the post alone until it is ready.
        if (skipped.some((item) => item.locale === other && item.slug === post.translation)) { post.translation = ""; continue; }
        throw new Error(`${post.source}: translation "${post.translation}" is not a post in content/blog/${other}/.`);
      }
      if (pair.translation !== post.slug) throw new Error(`${post.source}: ${pair.source} must name "${post.slug}" as its translation.`);
    }
  }
  return { posts, skipped };
}
