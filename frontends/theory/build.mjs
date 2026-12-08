// Собирает статический сайт теории из docs/theory/*.md (единственный источник правды).
// Выход: frontends/theory/dist — index.html, по странице на модуль, style.css.
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { marked } from 'marked';
import { COPY_JS, CSS, esc, plain, slugger } from './site.mjs';

const HERE = import.meta.dirname;
const SRC = path.resolve(HERE, '../../docs/theory');
const SIMPLE = path.join(SRC, 'simple');
const OUT = path.join(HERE, 'dist');

function firstParagraph(md) {
  for (const block of md.replace(/```[\s\S]*?```/g, '\n\n').split(/\n\s*\n/)) {
    const b = block.trim();
    if (b && !/^(#|\||[-*]\s|\d+\.\s|>|<)/.test(b)) return plain(b);
  }
  return '';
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
      <a class="plain" href="/guide/">Гайд</a>
      <a class="plain" href="/code/">Код</a>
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
