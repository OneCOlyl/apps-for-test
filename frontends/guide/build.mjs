// Собирает страницу /guide/ из docs/GUIDE.md (единственный источник правды) и скриншотов docs/guide/.
// Выход: frontends/guide/dist — index.html, style.css, guide/*.webp, mermaid.min.js.
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { marked } from 'marked';
import { COPY_JS, CSS, esc, plain, slugger } from '../theory/site.mjs';

const HERE = import.meta.dirname;
const DOCS = path.resolve(HERE, '../../docs');
const OUT = path.join(HERE, 'dist');
const require = createRequire(import.meta.url);

// Ссылки GUIDE.md написаны для GitHub (относительно docs/). В браузере ведут на сайты полигона.
const href = (url) => {
  if (/^[a-z]+:|^\/|^#/.test(url)) return url;
  const [file, hash = ''] = url.split('#');
  const anchor = hash ? `#${hash}` : '';
  if (file === 'CODE.md') return `/code/${anchor}`;
  if (file.startsWith('theory/')) return `/theory/${file.slice(7).replace(/\.md$/, '.html')}${anchor}`;
  return `/code/src/docs/${file}.html${anchor}`;
};

const headings = [];
const slug = slugger();
marked.use({
  gfm: true,
  renderer: {
    heading({ tokens, depth }) {
      const html = this.parser.parseInline(tokens);
      const id = slug(html);
      headings.push({ depth, id, html });
      return `<h${depth} id="${esc(id)}">${html}</h${depth}>\n`;
    },
    code({ text, lang }) {
      const language = (lang || '').split(/\s+/)[0];
      if (language === 'mermaid') return `<pre class="mermaid">${esc(text)}</pre>\n`;
      const button = language ? '<button class="copy" type="button" aria-label="Скопировать код">копировать</button>' : '';
      return `<pre class="code">${button}<code>${esc(text)}</code></pre>\n`;
    },
    link({ href: url, tokens }) {
      return `<a href="${esc(href(url))}">${this.parser.parseInline(tokens)}</a>`;
    },
    // Скриншот с подписью; клик открывает оригинал в полном размере.
    image({ href: src, text }) {
      return `<figure><a href="${esc(src)}" target="_blank"><img src="${esc(src)}" alt="${esc(text)}" loading="lazy" /></a><figcaption>${esc(text)}</figcaption></figure>`;
    },
  },
});

// Абзац из одной картинки marked оборачивает в <p>; <figure> внутри <p> — невалидный HTML.
const unwrapFigures = (html) => html.replace(/<p>(<figure>[\s\S]*?<\/figure>)<\/p>/g, '$1');

const GUIDE_CSS = `
article { max-width:960px; }
figure { margin:0 0 28px; }
figure img { max-width:100%; border:1px solid var(--line); border-radius:10px; }
figure a:hover { text-decoration:none; }
figure a:hover img { border-color:var(--accent); }
pre.mermaid { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px; margin:0 0 18px; text-align:center; overflow-x:auto; }
pre.mermaid .label { margin:0; font-size:inherit; letter-spacing:normal; text-transform:none; }
.side nav a.sub { padding-left:22px; font-size:13px; color:var(--muted); }
`;

const main = async () => {
  const md = await readFile(path.join(DOCS, 'GUIDE.md'), 'utf8');
  const h1 = md.match(/^#\s+(.*)$/m)?.[1] ?? 'Гайд';
  const body = unwrapFigures(marked.parse(md.replace(/^#\s+.*$/m, '')));
  const toc = headings.filter((h) => h.depth === 2);

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await cp(path.join(DOCS, 'guide'), path.join(OUT, 'guide'), { recursive: true });
  await copyFile(require.resolve('mermaid/dist/mermaid.min.js'), path.join(OUT, 'mermaid.min.js'));
  await writeFile(path.join(OUT, 'style.css'), CSS.trimStart() + GUIDE_CSS);

  const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(h1)} — High-Load Lab</title>
<meta name="description" content="${esc(plain(md).slice(0, 180))}" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%235b8cff'/%3E%3C/svg%3E" />
<link rel="stylesheet" href="style.css" />
</head>
<body>
<div class="shell">
  <aside class="side">
    <a class="brand" href="/">High-Load Lab<small>учебный полигон</small></a>
    <nav>
      <div class="label">Гайд</div>
      ${toc.map((h) => `<a class="sub" href="#${esc(h.id)}">${h.html}</a>`).join('\n      ')}
      <div class="label">Полигон</div>
      <a class="plain" href="/console/">Console</a>
      <a class="plain" href="/theory/">Теория</a>
      <a class="plain" href="/code/">Код</a>
      <a class="plain" href="/">Хаб</a>
    </nav>
  </aside>
  <main>
    <article>
      <p class="crumb">High-Load Lab</p>
      <h1>${esc(h1)}</h1>
      ${body}
    </article>
  </main>
</div>
<script>${COPY_JS}</script>
<script src="mermaid.min.js"></script>
<script>mermaid.initialize({ startOnLoad: true, theme: 'dark', securityLevel: 'strict' });</script>
</body>
</html>
`;
  await writeFile(path.join(OUT, 'index.html'), html);
  console.log(`guide: ${toc.length} разделов → ${path.relative(process.cwd(), OUT)}`);
};

await main();
