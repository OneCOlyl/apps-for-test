// Собирает статический сайт «Код»: docs/CODE.md (документация по коду) + браузер всех исходников репозитория.
// Выход: frontends/code/dist — index.html (документация), src/<путь>.html (файл), src/<каталог>/index.html (каталог).
// Подсветка делается при сборке (highlight.js), в браузер уходит готовый HTML; JS нужен только для mermaid и копирования.
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import hljs from 'highlight.js';
import { Marked } from 'marked';
import { COPY_JS, CSS, esc, slugger } from '../theory/site.mjs';

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, '../..');
const DOC = 'docs/CODE.md';
const OUT = path.join(HERE, 'dist');
const BASE = '/code/';
const require = createRequire(import.meta.url);

// Что не является исходным кодом: зависимости, артефакты сборки, кэши IDE/агентов, lock-файлы, бинарники.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'target', '.angular', '.git', '.idea', '.serena', '.agents', '.gradle']);
const SKIP_FILES = new Set(['package-lock.json', 'Cargo.lock', 'go.sum', '.env']);
const MAX_BYTES = 512 * 1024;

// Расширение/имя → язык highlight.js. Файлы вне таблицы не показываются (картинки, бинарники).
const BY_EXT = {
  go: 'go', ts: 'typescript', tsx: 'typescript', js: 'javascript', mjs: 'javascript', java: 'java', rs: 'rust',
  py: 'python', vue: 'xml', svelte: 'xml', html: 'xml', xml: 'xml', css: 'css', json: 'json', yaml: 'yaml',
  yml: 'yaml', toml: 'ini', sql: 'sql', inc: 'sql', conf: 'nginx', md: 'markdown',
};
const BY_NAME = {
  Dockerfile: 'dockerfile', Makefile: 'makefile', '.gitignore': 'plaintext', '.dockerignore': 'plaintext',
  '.env.example': 'bash', '.prettierrc': 'json', 'go.mod': 'plaintext',
};
const langOf = (file) => BY_NAME[path.basename(file)] ?? BY_EXT[path.extname(file).slice(1)];

const fileUrl = (p) => `${BASE}src/${p}.html`;
const dirUrl = (p) => (p ? `${BASE}src/${p}/` : `${BASE}src/`);

// ---------- сбор файлов ----------

/** Дерево каталога: { name, path, dirs: [...], files: [{ name, path, lang, lines, bytes }] }. */
async function walk(rel = '') {
  const node = { name: path.basename(rel) || 'репозиторий', path: rel, dirs: [], files: [] };
  const entries = await readdir(path.join(REPO, rel), { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      const child = await walk(p);
      if (child.dirs.length || child.files.length) node.dirs.push(child);
    } else if (e.isFile() && !SKIP_FILES.has(e.name)) {
      const lang = langOf(p);
      const { size } = await stat(path.join(REPO, p));
      if (lang && size <= MAX_BYTES) node.files.push({ name: e.name, path: p, lang, bytes: size });
    }
  }
  return node;
}

const allFiles = (node) => [...node.files, ...node.dirs.flatMap(allFiles)];
const allDirs = (node) => [node, ...node.dirs.flatMap(allDirs)];

// ---------- подсветка ----------

/**
 * Разбивает HTML highlight.js на строки. Токен (комментарий, строка) может занимать несколько строк,
 * поэтому на переводе строки открытые <span> закрываются и открываются заново на следующей.
 */
function splitLines(html) {
  const lines = [];
  const open = [];
  let cur = '';
  for (const [, opening, closing, text] of html.matchAll(/(<span[^>]*>)|(<\/span>)|([^<]+)/g)) {
    if (opening) {
      open.push(opening);
      cur += opening;
    } else if (closing) {
      open.pop();
      cur += closing;
    } else {
      const parts = text.split('\n');
      cur += parts[0];
      for (let i = 1; i < parts.length; i++) {
        lines.push(cur + '</span>'.repeat(open.length));
        cur = open.join('') + parts[i];
      }
    }
  }
  lines.push(cur);
  return lines;
}

const highlight = (code, lang) =>
  hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : esc(code);

// ---------- ссылки из документации на файлы ----------

function makeResolver(files, dirs) {
  const filePaths = new Set(files.map((f) => f.path));
  const dirPaths = new Set(dirs.map((d) => d.path).filter(Boolean));
  const unique = (paths, tail) => {
    const hits = [...paths].filter((p) => p === tail || p.endsWith(`/${tail}`));
    return hits.length === 1 ? hits[0] : null;
  };
  /** Текст из `code` → { kind, path } или null. Понимает пути целиком, хвосты (`lab-vanilla/src/main.ts`) и `{a,b}`. */
  return (raw) => {
    let t = raw.trim().replace(/\/$/, '');
    if (!t || /\s/.test(t)) return null;
    if (t.includes('{')) t = t.slice(0, t.indexOf('{')).replace(/\/[^/]*$/, '');
    if (!t) return null;
    if (filePaths.has(t)) return { kind: 'file', path: t };
    if (dirPaths.has(t)) return { kind: 'dir', path: t };
    if (!t.includes('/') && !/^[A-Z]\w+$|\.[a-z]+$/.test(t)) return null; // одиночные слова вроде `accounts` не трогаем
    const f = unique(filePaths, t);
    if (f) return { kind: 'file', path: f };
    const d = unique(dirPaths, t);
    return d ? { kind: 'dir', path: d } : null;
  };
}

/** Рендер docs/CODE.md: заголовки с id, подсветка блоков кода, mermaid, ссылки на исходники и обратные ссылки. */
function renderDoc(md, resolve, files) {
  const headings = [];
  const mentions = new Map(); // path → [{ id, title }]
  const slug = slugger();
  let section = null;
  let capture = null; // пока рендерится заголовок — сюда, а не в предыдущий раздел
  const mention = (p) => {
    if (capture) return void capture.push(p);
    if (!section) return;
    const list = mentions.get(p) ?? [];
    if (!list.some((s) => s.id === section.id)) list.push(section);
    mentions.set(p, list);
  };
  const docDir = path.posix.dirname(DOC);
  const hrefOf = (href) => {
    if (/^([a-z]+:|#|\/)/.test(href)) return href;
    const [target, hash = ''] = href.split('#');
    const p = path.posix.normalize(path.posix.join(docDir, target)).replace(/\/$/, '');
    if (/^docs\/theory\/\d.*\.md$/.test(p)) return `/theory/${path.posix.basename(p, '.md')}.html${hash && `#${hash}`}`;
    if (p === 'docs/theory') return '/theory/';
    if (p === 'docs/GUIDE.md') return `/guide/${hash && `#${hash}`}`;
    if (files.has(p)) return fileUrl(p);
    return dirUrl(p);
  };

  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        // Пути в самом заголовке относятся к этому разделу, а не к предыдущему: собираем их и учитываем после.
        capture = [];
        const html = this.parser.parseInline(tokens);
        const caught = capture;
        capture = null;
        const text = html.replace(/<[^>]+>/g, ''); // уже экранирован: вставляется в HTML как есть
        const id = slug(text);
        headings.push({ depth, id, text });
        if (depth >= 2) section = { id, text };
        caught.forEach(mention);
        return `<h${depth} id="${esc(id)}">${html}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const language = (lang || '').split(/\s+/)[0];
        if (language === 'mermaid') return `<pre class="mermaid">${esc(text)}</pre>\n`;
        const button = language ? '<button class="copy" type="button" aria-label="Скопировать код">копировать</button>' : '';
        return `<pre class="code">${button}<code>${highlight(text, language)}</code></pre>\n`;
      },
      codespan({ text }) {
        const hit = resolve(text);
        if (!hit) return `<code>${esc(text)}</code>`;
        if (hit.kind === 'file') mention(hit.path);
        return `<a class="src-link" href="${hit.kind === 'file' ? fileUrl(hit.path) : dirUrl(hit.path)}"><code>${esc(text)}</code></a>`;
      },
      link({ href, title, tokens }) {
        const t = title ? ` title="${esc(title)}"` : '';
        return `<a href="${esc(hrefOf(href))}"${t}>${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
  const h1 = md.match(/^#\s+(.*)$/m);
  const html = marked.parse(md.replace(/^#\s+.*$/m, ''));
  return { title: h1 ? h1[1].trim() : 'Код', html, headings, mentions };
}

// ---------- разметка ----------

const EXTRA_CSS = `
.shell.code-shell { max-width:1480px; grid-template-columns:300px minmax(0,1fr); }
.doc article { max-width:84ch; }
.tree { font-size:13px; line-height:1.5; margin-top:4px; }
.tree summary { cursor:pointer; padding:2px 6px; border-radius:5px; color:var(--muted); list-style:none; white-space:nowrap; }
.tree summary::-webkit-details-marker { display:none; }
.tree summary::before { content:'▸'; display:inline-block; width:14px; color:var(--muted); }
.tree details[open] > summary::before { content:'▾'; }
.tree summary:hover, .tree a:hover { background:var(--panel); color:var(--fg); text-decoration:none; }
.tree .kids { margin-left:9px; padding-left:6px; border-left:1px solid var(--line); }
.tree a { display:block; padding:2px 6px 2px 20px; border-radius:5px; color:var(--fg); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tree a.on { background:var(--panel); color:var(--accent); }
.path { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:20px; margin:0 0 6px; word-break:break-all; }
.path a { color:var(--muted); }
.path b { color:var(--fg); font-weight:600; }
.file-meta { display:flex; flex-wrap:wrap; gap:6px 18px; align-items:center; color:var(--muted); font-size:13px; margin:0 0 14px; }
.file-meta .copy { position:static; }
.backlinks { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:10px 14px; margin:0 0 16px; font-size:14px; }
.backlinks b { color:var(--muted); font-weight:500; margin-right:6px; }
.backlinks a { margin-right:12px; }
.src { background:var(--code); border:1px solid var(--line); border-radius:10px; padding:10px 0; margin:0; overflow-x:auto; font-size:13px; line-height:1.55; }
.src code { background:none; border:0; padding:0; font-size:13px; white-space:pre; display:block; min-width:max-content; }
.src .line { display:block; padding-right:16px; }
.src .line:target { background:#1d2638; }
.src .ln { display:inline-block; width:5ch; margin-right:14px; padding-right:8px; text-align:right; color:#4a5366; border-right:1px solid var(--line); user-select:none; }
.src .ln:hover { color:var(--fg); text-decoration:none; }
.listing { list-style:none; padding:0; margin:0; border:1px solid var(--line); border-radius:10px; overflow:hidden; font-size:14px; }
.listing li { display:flex; justify-content:space-between; gap:16px; padding:8px 14px; border-top:1px solid var(--line); }
.listing li:first-child { border-top:0; }
.listing li span { color:var(--muted); font-variant-numeric:tabular-nums; }
.stats { display:flex; flex-wrap:wrap; gap:8px 22px; color:var(--muted); font-size:13px; margin:0 0 24px; }
.stats b { color:var(--fg); }
a.src-link code { color:var(--accent); border-color:#2c3c66; }
a.src-link:hover { text-decoration:none; }
a.src-link:hover code { border-color:var(--accent); }
pre.mermaid { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px; margin:0 0 18px; text-align:center; overflow-x:auto; }
/* У mermaid свой класс .label — сбрасываем стиль подписей боковой панели. */
pre.mermaid .label { margin:0; font-size:inherit; letter-spacing:normal; text-transform:none; }
.src, .code { tab-size:4; }
/* Своя строка-контейнер: табы отсчитываются от начала кода, а не от колонки номеров. */
.src .lc { display:inline-block; }
@media (max-width:900px) {
  .shell.code-shell { grid-template-columns:1fr; }
  .tree { display:none; }
}
`;

const SRC_COPY_JS = `
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.copy-src');
  if (!btn) return;
  const text = [...document.querySelectorAll('.src .lc')].map((l) => l.textContent).join('\\n');
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'скопировано';
  } catch {
    btn.textContent = 'не удалось';
  }
  setTimeout(() => (btn.textContent = 'копировать файл'), 1200);
});
`;

function treeHtml(node, active) {
  const inside = (p) => active === p || active.startsWith(`${p}/`);
  const dirs = node.dirs
    .map((d) => `<details${inside(d.path) ? ' open' : ''}><summary>${esc(d.name)}</summary><div class="kids">${treeHtml(d, active)}</div></details>`)
    .join('');
  const files = node.files
    .map((f) => `<a href="${fileUrl(f.path)}"${f.path === active ? ' class="on"' : ''} title="${esc(f.path)}">${esc(f.name)}</a>`)
    .join('');
  return dirs + files;
}

const page = ({ title, body, tree, active, nav, scripts = '', cls = '' }) => `<!doctype html>
<html lang="ru">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%235b8cff'/%3E%3C/svg%3E" />
<link rel="stylesheet" href="${BASE}style.css" />
</head>
<body class="${cls}">
<div class="shell code-shell">
  <aside class="side">
    <a class="brand" href="/">High-Load Lab<small>учебный полигон</small></a>
    <nav>
      <div class="label">Код</div>
      <a href="${BASE}" class="${nav === 'doc' ? 'on' : ''}"><span>Документация по коду</span></a>
      <a href="${dirUrl('')}" class="${nav === 'src' ? 'on' : ''}"><span>Все файлы</span></a>
      <div class="label">Полигон</div>
      <a class="plain" href="/guide/">Гайд</a>
      <a class="plain" href="/theory/">Теория</a>
      <a class="plain" href="/console/">Console</a>
      <a class="plain" href="/">Лаборатории</a>
    </nav>
    <div class="label">Файлы</div>
    <div class="tree">${treeHtml(tree, active)}</div>
  </aside>
  <main>
${body}
  </main>
</div>
<script>${COPY_JS}${SRC_COPY_JS}</script>
${scripts}
</body>
</html>
`;

const crumbs = (p) => {
  const parts = p.split('/');
  const links = [`<a href="${dirUrl('')}">/</a>`];
  for (let i = 0; i < parts.length - 1; i++) links.push(`<a href="${dirUrl(parts.slice(0, i + 1).join('/'))}">${esc(parts[i])}/</a>`);
  return `${links.join('')}<b>${esc(parts.at(-1))}</b>`;
};

const fmt = new Intl.NumberFormat('ru-RU');
const kb = (b) => (b < 1024 ? `${b} Б` : `${(b / 1024).toFixed(1)} КБ`);
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};

// ---------- сборка ----------

const tree = await walk();
const files = allFiles(tree);
const dirs = allDirs(tree);
if (!files.some((f) => f.path === DOC)) throw new Error(`Нет ${DOC} в ${REPO}`);

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const hljsCss = await readFile(require.resolve('highlight.js/styles/github-dark.min.css'), 'utf8');
await writeFile(path.join(OUT, 'style.css'), CSS.trimStart() + EXTRA_CSS + hljsCss);
await copyFile(require.resolve('mermaid/dist/mermaid.min.js'), path.join(OUT, 'mermaid.min.js'));

// Исходники читаем один раз: нужны и для страниц, и для счётчиков строк.
const sources = new Map();
for (const f of files) {
  const text = await readFile(path.join(REPO, f.path), 'utf8');
  sources.set(f.path, text);
  f.lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}
const linesIn = (d) => allFiles(d).reduce((s, f) => s + f.lines, 0);

// Документация
const doc = renderDoc(sources.get(DOC), makeResolver(files, dirs), new Set(files.map((f) => f.path)));
const toc = doc.headings.filter((h) => h.depth === 2);
const totalLines = linesIn(tree);
await writeFile(
  path.join(OUT, 'index.html'),
  page({
    title: `${doc.title} — High-Load Lab`,
    tree,
    active: '',
    nav: 'doc',
    cls: 'doc',
    body: `<article>
<p class="crumb">Код · <a href="${fileUrl(DOC)}">${DOC}</a></p>
<h1>${esc(doc.title)}</h1>
<p class="stats"><span><b>${fmt.format(files.length)}</b> ${plural(files.length, 'файл', 'файла', 'файлов')}</span><span><b>${fmt.format(totalLines)}</b> строк</span><span>пути в тексте — ссылки на исходники</span></p>
<nav class="toc"><b>Разделы</b><ul>${toc.map((h) => `<li><a href="#${esc(h.id)}">${h.text}</a></li>`).join('')}</ul></nav>
${doc.html}
</article>`,
    scripts: `<script src="${BASE}mermaid.min.js"></script>
<script>mermaid.initialize({ startOnLoad: true, theme: 'dark', securityLevel: 'strict' });</script>`,
  }),
);

// Файлы
for (const f of files) {
  const text = sources.get(f.path);
  const lines = splitLines(highlight(text.endsWith('\n') ? text.slice(0, -1) : text, f.lang));
  const code = lines
    .map((l, i) => `<span class="line" id="L${i + 1}"><a class="ln" href="#L${i + 1}">${i + 1}</a><span class="lc">${l}</span></span>`)
    .join('');
  const refs = doc.mentions.get(f.path) ?? [];
  const backlinks = refs.length
    ? `<div class="backlinks"><b>В документации:</b>${refs.map((r) => `<a href="${BASE}#${esc(r.id)}">${r.text}</a>`).join('')}</div>`
    : '';
  const out = path.join(OUT, 'src', `${f.path}.html`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(
    out,
    page({
      title: `${f.path} — код High-Load Lab`,
      tree,
      active: f.path,
      nav: 'src',
      body: `<p class="path">${crumbs(f.path)}</p>
<div class="file-meta"><span>${fmt.format(f.lines)} строк</span><span>${kb(f.bytes)}</span><span>${f.lang}</span><button class="copy copy-src" type="button">копировать файл</button></div>
${backlinks}
<pre class="src"><code>${code}</code></pre>`,
    }),
  );
}

// Каталоги
for (const d of dirs) {
  const items = [
    ...d.dirs.map((c) => `<li><a href="${dirUrl(c.path)}">${esc(c.name)}/</a><span>${fmt.format(linesIn(c))} строк</span></li>`),
    ...d.files.map((f) => `<li><a href="${fileUrl(f.path)}">${esc(f.name)}</a><span>${fmt.format(f.lines)} строк</span></li>`),
  ].join('');
  const out = path.join(OUT, 'src', d.path, 'index.html');
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(
    out,
    page({
      title: `${d.path || 'Все файлы'} — код High-Load Lab`,
      tree,
      active: d.path,
      nav: 'src',
      body: `<p class="path">${d.path ? crumbs(d.path) : '<b>/</b>'}</p>
<p class="stats"><span><b>${fmt.format(allFiles(d).length)}</b> файлов</span><span><b>${fmt.format(linesIn(d))}</b> строк</span></p>
<ul class="listing">${items}</ul>`,
    }),
  );
}

console.log(`code: ${files.length} файлов, ${totalLines} строк → ${path.relative(process.cwd(), OUT)}`);
