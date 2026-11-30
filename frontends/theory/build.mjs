// Собирает статический сайт теории из docs/theory/*.md (единственный источник правды).
// Выход: frontends/theory/dist — index.html, по странице на модуль, style.css.
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { marked } from 'marked';

const HERE = import.meta.dirname;
const SRC = path.resolve(HERE, '../../docs/theory');
const SIMPLE = path.join(SRC, 'simple');
const OUT = path.join(HERE, 'dist');

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const plain = (md) =>
  md
    .replace(/<figure>[\s\S]*?<\/figure>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function firstParagraph(md) {
  for (const block of md.replace(/```[\s\S]*?```/g, '\n\n').split(/\n\s*\n/)) {
    const b = block.trim();
    if (b && !/^(#|\||[-*]\s|\d+\.\s|>|<)/.test(b)) return plain(b);
  }
  return '';
}

function slugger() {
  const seen = new Map();
  return (text) => {
    const base =
      plain(text)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s+/g, '-') || 'section';
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

// Заголовки получают id (для содержания), код — метку языка и кнопку копирования.
let headings = [];
let slug = slugger();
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
      // Кнопка копирования нужна командам и запросам, а не формулам.
      const button = language
        ? '<button class="copy" type="button" aria-label="Скопировать код">копировать</button>'
        : '';
      return `<pre class="code">${button}<code>${esc(text)}</code></pre>\n`;
    },
  },
});

const CSS = `
:root { color-scheme: dark; --bg:#0f1218; --panel:#171b24; --line:#262c3a; --fg:#e6e9ef; --muted:#8a93a6; --accent:#5b8cff; --code:#10141c; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:16px/1.7 system-ui,sans-serif; -webkit-font-smoothing:antialiased; }
a { color:var(--accent); text-decoration:none; }
a:hover { text-decoration:underline; }
a:focus-visible, button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; border-radius:4px; }
.shell { display:grid; grid-template-columns:270px minmax(0,1fr); gap:40px; max-width:1180px; margin:0 auto; padding:0 24px 64px; }
.side { position:sticky; top:0; align-self:start; max-height:100vh; overflow:auto; padding:28px 0 24px; }
.brand { display:block; font-size:16px; font-weight:650; color:var(--fg); margin-bottom:4px; }
.brand small { display:block; font-weight:400; color:var(--muted); font-size:12px; }
.label { margin:22px 0 8px; font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); }
.side nav a { display:flex; gap:10px; align-items:baseline; padding:7px 10px; border-radius:7px; color:var(--fg); font-size:14px; border:1px solid transparent; }
.side nav a:hover { background:var(--panel); text-decoration:none; }
.side nav a.on { background:var(--panel); border-color:var(--line); }
.side nav a b { color:var(--muted); font-weight:500; font-variant-numeric:tabular-nums; }
.side nav a.on b { color:var(--accent); }
.side nav a.plain { color:var(--muted); }
main { padding-top:40px; min-width:0; }
article { max-width:68ch; }
.crumb { margin:0 0 10px; color:var(--muted); font-size:13px; }
article > h1 { margin:0 0 8px; font-size:32px; line-height:1.25; letter-spacing:-.01em; }
.meta { color:var(--muted); font-size:13px; margin:0 0 28px; }
.toc { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px 18px; margin:0 0 32px; font-size:14px; }
.toc b { display:block; font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); margin-bottom:6px; }
.toc ul { margin:0; padding:0; list-style:none; }
.toc li { margin:2px 0; }
.toc li.h3 { margin-left:16px; }
.toc a { color:var(--fg); }
h2 { margin:44px 0 14px; font-size:23px; line-height:1.35; }
h3 { margin:30px 0 10px; font-size:18px; line-height:1.4; }
p, ul, ol { margin:0 0 16px; }
li { margin:6px 0; }
strong { color:#fff; }
code { background:var(--code); border:1px solid var(--line); border-radius:4px; padding:1px 5px; font-size:13.5px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
.code { position:relative; background:var(--code); border:1px solid var(--line); border-radius:10px; padding:14px 16px; overflow-x:auto; margin:0 0 18px; }
.code code { background:none; border:0; padding:0; font-size:13px; line-height:1.6; white-space:pre; }
.copy { position:absolute; top:6px; right:8px; background:var(--panel); color:var(--muted); border:1px solid var(--line); border-radius:6px; font:12px system-ui,sans-serif; padding:3px 8px; cursor:pointer; }
.copy:hover { color:var(--fg); }
blockquote { margin:0 0 26px; padding:14px 18px; background:var(--panel); border-left:3px solid var(--accent); border-radius:0 10px 10px 0; color:#cdd3df; font-size:16px; }
blockquote p { margin:0; }
table { border-collapse:collapse; width:100%; margin:0 0 18px; font-size:14px; display:block; overflow-x:auto; }
th, td { border:1px solid var(--line); padding:7px 10px; text-align:left; vertical-align:top; }
th { background:var(--panel); }
hr { border:0; border-top:1px solid var(--line); margin:32px 0; }
figure { margin:0 0 28px; }
img { display:block; width:100%; max-width:480px; height:auto; margin:0 auto; border-radius:12px; }
figcaption { margin-top:10px; color:var(--muted); font-size:13.5px; line-height:1.5; text-align:center; }
.pager { display:flex; justify-content:space-between; gap:16px; margin:48px 0 0; padding-top:20px; border-top:1px solid var(--line); font-size:14px; }
.pager a { display:block; max-width:46%; }
.pager span { display:block; color:var(--muted); font-size:12px; }
.pager .next { margin-left:auto; text-align:right; }
.cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:12px; margin:28px 0 0; padding:0; list-style:none; }
.cards a { display:block; height:100%; background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px 18px; color:var(--fg); }
.cards a:hover { border-color:var(--accent); text-decoration:none; }
.cards b { display:block; font-size:15px; margin-bottom:6px; }
.cards b i { font-style:normal; color:var(--accent); margin-right:8px; font-variant-numeric:tabular-nums; }
.cards p { margin:0 0 10px; color:var(--muted); font-size:13px; }
.cards span { color:var(--muted); font-size:12px; }
.lead { color:#cdd3df; font-size:16px; }
.levels { display:inline-flex; gap:4px; background:var(--panel); border:1px solid var(--line); border-radius:9px; padding:3px; margin:0 0 28px; }
.levels button { appearance:none; border:0; background:transparent; color:var(--muted); font:inherit; font-size:14px; padding:6px 12px; border-radius:6px; cursor:pointer; }
.levels button:hover { color:var(--fg); }
.levels button[aria-pressed="true"] { background:var(--line); color:var(--fg); }
.level[hidden] { display:none; }
.level-meta { color:var(--muted); font-size:13px; margin:0 0 20px; }
@media (max-width:900px) {
  .shell { grid-template-columns:1fr; gap:0; padding:0 18px 48px; }
  .side { position:static; max-height:none; padding:20px 0 4px; }
  .side nav { display:flex; flex-wrap:nowrap; gap:6px; overflow-x:auto; padding-bottom:6px; }
  .side nav a { padding:6px 10px; white-space:nowrap; flex:none; }
  .label { margin:14px 8px 6px 0; flex:none; align-self:center; }
  main { padding-top:24px; }
  article > h1 { font-size:26px; }
  .copy { position:static; float:right; margin:-6px -6px 6px 10px; }
}
`;

const COPY_JS = `
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.copy');
  if (!btn) return;
  const code = btn.parentElement.querySelector('code');
  try {
    await navigator.clipboard.writeText(code.innerText);
    btn.textContent = 'скопировано';
  } catch {
    btn.textContent = 'Ctrl+C';
  }
  setTimeout(() => (btn.textContent = 'копировать'), 1200);
});
`;

const LEVEL_JS = `
const levelKey = 'theory-level';
const levelSections = [...document.querySelectorAll('.level')];
const levelButtons = [...document.querySelectorAll('.levels button')];
const applyLevel = (level) => {
  levelSections.forEach((s) => (s.hidden = s.dataset.level !== level));
  levelButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.level === level)));
};
applyLevel(localStorage.getItem(levelKey) || 'simple');
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.levels button');
  if (!btn) return;
  localStorage.setItem(levelKey, btn.dataset.level);
  applyLevel(btn.dataset.level);
});
`;

const navHtml = (chapters, activeSlug) => `
  <aside class="side">
    <a class="brand" href="/">High-Load Lab<small>учебный полигон</small></a>
    <nav>
      <div class="label">Теория</div>
      ${chapters
        .map(
          (c) => `<a href="${c.file}" class="${c.slug === activeSlug ? 'on' : ''}"><b>${c.num}</b><span>${esc(c.title)}</span></a>`,
        )
        .join('\n      ')}
      <div class="label">Полигон</div>
      <a class="plain" href="/console/">Console</a>
      <a class="plain" href="/">Лаборатории</a>
    </nav>
  </aside>`;

const page = ({ title, description, body, chapters, activeSlug }) => `<!doctype html>
<html lang="ru">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%235b8cff'/%3E%3C/svg%3E" />
<link rel="stylesheet" href="style.css" />
</head>
<body>
<div class="shell">
${navHtml(chapters, activeSlug)}
<main>
${body}
</main>
</div>
<script>${COPY_JS}${LEVEL_JS}</script>
</body>
</html>
`;

const readChapters = async () => {
  const files = (await readdir(SRC)).filter((f) => /^\d.*\.md$/.test(f)).sort();
  const hookOf = (md) => plain((md.match(/^>\s+(.*)$/m) || [])[1] ?? '');
  return Promise.all(
    files.map(async (file) => {
      const [num] = file.split('-');
      const expertMd = await readFile(path.join(SRC, file), 'utf8');
      const simpleMd = await readFile(path.join(SIMPLE, file), 'utf8').catch(() => expertMd);
      const h1 = expertMd.match(/^#\s+(.*)$/m);
      const title = (h1 ? h1[1] : file).replace(/^\d+[.)]\s*/, '').trim();
      const bodyOf = (md) => md.replace(/^#\s+.*$/m, '');
      return {
        file: file.replace(/\.md$/, '.html'),
        slug: file.replace(/\.md$/, ''),
        num,
        title,
        simple: { body: bodyOf(simpleMd), hook: hookOf(simpleMd) },
        expert: { body: bodyOf(expertMd), hook: hookOf(expertMd) },
      };
    }),
  );
};

// Сбрасывает накопители заголовков и рендерит один уровень изложения.
const renderSection = (md) => {
  headings = [];
  slug = slugger();
  const html = marked.parse(md);
  const words = plain(md).split(/\s+/).length;
  return { html, minutes: Math.max(1, Math.round(words / 180)), toc: headings.filter((h) => h.depth <= 3) };
};

const tocHtml = (toc) =>
  toc.length > 2
    ? `<nav class="toc"><b>На странице</b><ul>${toc
        .map((h) => `<li class="h${h.depth}"><a href="#${esc(h.id)}">${h.html}</a></li>`)
        .join('')}</ul></nav>`
    : '';

const levelsHtml = (c) => {
  const simple = renderSection(c.simple.body);
  const expert = renderSection(c.expert.body);
  const html = `
<div class="levels" role="group" aria-label="Уровень изложения">
  <button type="button" data-level="simple">Как пятикласснику</button>
  <button type="button" data-level="expert">Для специалиста</button>
</div>
<section class="level" data-level="simple">
  <p class="level-meta">Простыми словами · ≈${simple.minutes} мин чтения</p>
  ${tocHtml(simple.toc)}
  ${simple.html}
</section>
<section class="level" data-level="expert" hidden>
  <p class="level-meta">Для специалиста · ≈${expert.minutes} мин чтения</p>
  ${tocHtml(expert.toc)}
  ${expert.html}
</section>`;
  return { html, simple, expert };
};

const main = async () => {
  const chapters = await readChapters();
  if (!chapters.length) throw new Error(`Нет модулей в ${SRC}`);

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await cp(path.join(SRC, 'diagrams'), path.join(OUT, 'diagrams'), { recursive: true });
  await writeFile(path.join(OUT, 'style.css'), CSS.trimStart());

  const rendered = chapters.map((c) => ({ ...c, levels: levelsHtml(c) }));

  for (const [i, c] of rendered.entries()) {
    const prev = rendered[i - 1];
    const next = rendered[i + 1];
    const pager = `<nav class="pager">
  ${prev ? `<a href="${prev.file}"><span>← Модуль ${prev.num}</span>${esc(prev.title)}</a>` : '<span></span>'}
  ${next ? `<a class="next" href="${next.file}"><span>Модуль ${next.num} →</span>${esc(next.title)}</a>` : '<span></span>'}
</nav>`;
    const body = `<article>
<p class="crumb">Модуль ${c.num} из ${String(rendered.length).padStart(2, '0')}</p>
<h1>${esc(c.title)}</h1>
${c.levels.html}
${pager}
</article>`;
    await writeFile(
      path.join(OUT, c.file),
      page({
        title: `${c.num}. ${c.title} — High-Load Lab`,
        description: (c.simple.hook || plain(c.simple.body)).slice(0, 180),
        body,
        chapters: rendered,
        activeSlug: c.slug,
      }),
    );
  }

  const cards = rendered
    .map((c) => {
      const excerpt = c.simple.hook || firstParagraph(c.simple.body);
      const minutes = [c.levels.simple.minutes, c.levels.expert.minutes].filter((v, i, a) => a.indexOf(v) === i).join('–');
      return `<li><a href="${c.file}"><b><i>${c.num}</i>${esc(c.title)}</b><p>${esc(excerpt.slice(0, 150))}${excerpt.length > 150 ? '…' : ''}</p><span>2 уровня · ≈${minutes} мин</span></a></li>`;
    })
    .join('\n');

  const indexBody = `<article>
<p class="crumb">High-Load Lab</p>
<h1>Теория высоких нагрузок</h1>
<p class="lead">Семь модулей полигона: читаешь теорию, воспроизводишь эксперимент на живом сервисе, отвечаешь на вопросы. У каждого модуля два уровня — кнопка вверху страницы: «как пятикласснику» и «для специалиста». В конце модуля — ссылки на первоисточники, чтобы проверить каждое утверждение.</p>
<ol class="cards">
${cards}
</ol>
<p class="meta" style="margin-top:32px">Запуск полигона и лаборатории — <a href="/">в хабе</a>, сценарии нагрузки — <a href="/console/">в Console</a>, метрики — в <a href="http://localhost:3000">Grafana</a>.</p>
</article>`;

  await writeFile(
    path.join(OUT, 'index.html'),
    page({
      title: 'Теория — High-Load Lab',
      description: 'Учебные модули полигона высоких нагрузок: latency, пулы, гонки, идемпотентность, масштабирование, рантаймы, лимиты ОС.',
      body: indexBody,
      chapters: rendered,
      activeSlug: '',
    }),
  );

  console.log(`theory: ${rendered.length} модулей → ${path.relative(process.cwd(), OUT)}`);
};

await main();
