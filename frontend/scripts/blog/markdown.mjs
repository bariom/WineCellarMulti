// A small Markdown renderer for blog posts: what an article needs and nothing else.
// Text is escaped first, so HTML pasted into a draft shows as text and never runs.
//
// Supported: "## " and "### " headings, paragraphs, "- " and "1. " lists, "> " quotes,
// ![alt](/blog/image.jpg) images on their own line, **bold**, *italic*, and
// [links](https://… or /…). Each "## " heading opens a <section>, matching the guides.

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]);
}

// Only site-relative, http(s) or mailto links: no javascript:, data: or protocol-relative URLs.
function safeHref(url) {
  const value = url.trim();
  if (/^https?:\/\/[^\s]+$/i.test(value)) return value;
  if (/^\/(?!\/)[^\s]*$/.test(value)) return value;
  if (/^mailto:[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(value)) return value;
  throw new Error(`Link not allowed in a blog post: "${url}" (use https://…, mailto:… or a path starting with /)`);
}

export function inline(text) {
  let html = escapeHtml(text);
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label, url) => {
    const href = safeHref(url.replace(/&amp;/g, "&"));
    const external = /^https?:\/\//i.test(href) && !href.startsWith("https://vinaris.app");
    return `<a href="${escapeHtml(href)}"${external ? ' rel="noopener" target="_blank"' : ""}>${label}</a>`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^*])\*([^*\s][^*]*)\*(?!\*)/g, "$1<em>$2</em>");
  return html;
}

function image(line) {
  const match = line.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
  if (!match) return null;
  const [, alt, url] = match;
  if (!/^\/blog\/[\w./-]+\.(jpe?g|png|webp)$/i.test(url)) {
    throw new Error(`Blog images live in public/blog/ (got "${url}")`);
  }
  if (!alt.trim()) throw new Error(`Every blog image needs a description: ![description](${url})`);
  return `<figure><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"><figcaption>${inline(alt)}</figcaption></figure>`;
}

/** Markdown body to HTML sections. */
export function renderMarkdown(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections = [];
  let current = { heading: "", blocks: [] };
  let paragraph = [];
  let list = null;
  let quote = [];

  const flushParagraph = () => {
    if (paragraph.length) current.blocks.push(`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list) current.blocks.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) current.blocks.push(`<blockquote><p>${inline(quote.join(" "))}</p></blockquote>`);
    quote = [];
  };
  const flushAll = () => { flushParagraph(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flushAll(); continue; }
    if (line.startsWith("## ")) {
      flushAll();
      if (current.heading || current.blocks.length) sections.push(current);
      current = { heading: line.slice(3).trim(), blocks: [] };
      continue;
    }
    if (line.startsWith("### ")) { flushAll(); current.blocks.push(`<h3>${inline(line.slice(4).trim())}</h3>`); continue; }
    if (line.startsWith("# ")) throw new Error("Use ## for headings: the title comes from the front matter.");
    const figure = image(line);
    if (figure) { flushAll(); current.blocks.push(figure); continue; }
    const bullet = line.match(/^[-*] (.+)$/);
    const numbered = line.match(/^\d+\. (.+)$/);
    if (bullet || numbered) {
      flushParagraph(); flushQuote();
      const tag = bullet ? "ul" : "ol";
      if (list && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push((bullet || numbered)[1]);
      continue;
    }
    if (line.startsWith("> ")) { flushParagraph(); flushList(); quote.push(line.slice(2)); continue; }
    flushList(); flushQuote();
    paragraph.push(line);
  }
  flushAll();
  if (current.heading || current.blocks.length) sections.push(current);
  return sections.map(({ heading, blocks }) => `<section>${heading ? `<h2>${inline(heading)}</h2>` : ""}${blocks.join("")}</section>`).join("");
}

/** Plain words of a Markdown body, for reading time. */
export function wordCount(markdown) {
  return markdown.replace(/[#>*_[\]()!-]/g, " ").split(/\s+/).filter(Boolean).length;
}
