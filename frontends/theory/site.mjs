// Общее для статических сайтов (теория, код): экранирование, слаги заголовков, стили, кнопка «копировать».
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

export { COPY_JS, CSS, esc, plain, slugger };
