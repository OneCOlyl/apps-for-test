#!/usr/bin/env node
// E2E + мини-бенчмарк Frontend Lab: одни и те же сценарии во всех фреймворках.
//
//   node e2e/check.mjs                      # все лаборатории
//   node e2e/check.mjs vanilla react        # выбранные
//   LAB_URL=http://localhost:18090 CHROME=/usr/bin/google-chrome-stable node e2e/check.mjs
//
// Отдельный headless Chrome с временным профилем — не трогает твой браузер.
import puppeteer from 'puppeteer-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.LAB_URL ?? 'http://localhost:18090';
const ALL = ['vanilla', 'angular', 'react', 'vue', 'svelte', 'solid'];
const labs = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome-stable',
  headless: true,
  userDataDir: mkdtempSync(join(tmpdir(), 'lab-e2e-')),
  args: ['--no-first-run', '--enable-precise-memory-info', '--window-size=1400,1000'],
  defaultViewport: { width: 1400, height: 1000 },
});

const T = (name) => `[data-t="${name}"]`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failures = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function info(page) {
  return page.$eval(T('info'), (el) => el.textContent ?? '');
}
/** Число из info-строки вида «рендер: 12.3 ms». */
async function infoMs(page, key) {
  const text = await info(page);
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = text.match(new RegExp(`${k}: ([\\d\\s,.]+) ms`));
  return m ? Number(m[1].replace(/\s/g, '').replace(',', '.')) : NaN;
}
async function waitInfo(page, key, prev = '') {
  await page.waitForFunction(
    (sel, k, p) => {
      const t = document.querySelector(sel)?.textContent ?? '';
      return t.includes(k) && t !== p;
    },
    { timeout: 60_000 },
    T('info'),
    key,
    prev,
  );
}
async function select(page, name, value) {
  await page.select(T(name), String(value));
}
async function hudFps(page) {
  return page.$$eval('.lab-hud__row', (rows) => {
    const r = rows.find((x) => x.firstElementChild?.textContent === 'FPS');
    return Number(r?.lastElementChild?.textContent ?? NaN);
  });
}
async function tab(page, idx) {
  await page.click(`.lab-tab:nth-of-type(${idx})`);
  await sleep(300);
}
const rowIds = (page) => page.$$eval('.vt-row', (rows) =>
  rows.filter((r) => r.offsetParent !== null).map((r) => Number(r.children[1].textContent)));
const rowBalances = (page) => page.$$eval('.vt-row', (rows) =>
  rows.filter((r) => r.offsetParent !== null).map((r) => Number(r.children[3].textContent.replace(/[^\d,]/g, '').replace(',', '.'))));

for (const lab of labs) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const r = { lab };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      failures++;
      r[name] = `FAIL: ${e.message.split('\n')[0]}`;
      console.error(`  ✗ ${lab} ${name}: ${e.message.split('\n')[0]}`);
    }
  };
  console.log(`▶ ${lab}`);
  await page.goto(`${BASE}/${lab}/#table`, { waitUntil: 'networkidle0' });
  await page.waitForSelector(T('gen'));

  // ── Таблица: 1M строк, виртуальный скролл ──
  await step('table', async () => {
    await select(page, 'size', 1_000_000);
    await select(page, 'storage', 'columnar');
    await select(page, 'render', 'virtual');
    const before = await info(page);
    await page.click(T('gen'));
    await waitInfo(page, 'рендер', before);
    r.gen1M = await infoMs(page, 'генерация');
    r.render1M = await infoMs(page, 'рендер');
    const ids = await rowIds(page);
    assert(ids[0] === 1, `первая строка id=${ids[0]}`);
    assert(ids.length > 10 && ids.length < 60, `виртуальный скролл рендерит ${ids.length} строк`);

    // Скролл в самый низ: обход лимита высоты должен довести до id = 1 000 000.
    await page.$eval('.vt-viewport', (vp) => (vp.scrollTop = vp.scrollHeight));
    await sleep(300);
    const last = await rowIds(page);
    assert(last.includes(1_000_000), `внизу нет id 1000000 (есть ${last.at(-1)})`);

    // Середина: строка ≈ 500 000
    await page.$eval('.vt-viewport', (vp) => (vp.scrollTop = (vp.scrollHeight - vp.clientHeight) / 2));
    await sleep(300);
    const mid = await rowIds(page);
    assert(Math.abs(mid[10] - 500_000) < 50, `середина: id ${mid[10]}`);

    // Сортировка по убыванию
    let prev = await info(page);
    await select(page, 'sort', 'desc');
    await waitInfo(page, 'рендер', prev);
    r.sort1M = await infoMs(page, 'фильтр+сортировка');
    const bal = await rowBalances(page);
    assert(bal[0] >= bal[1] && bal[1] >= bal[2], `не отсортировано: ${bal.slice(0, 3)}`);

    // Фильтр: баланс от 999 000 ₽
    prev = await info(page);
    await page.type(T('min'), '999000');
    await waitInfo(page, 'рендер', prev);
    await sleep(500); // debounce
    const fb = await rowBalances(page);
    assert(fb.length > 0 && fb.every((b) => b >= 999000), `фильтр не работает: ${fb.slice(0, 3)}`);
    // Сброс фильтра настоящим вводом (с событием input), иначе приложение о нём не узнает.
    await page.focus(T('min'));
    await page.keyboard.press('End');
    for (let i = 0; i < 10; i++) await page.keyboard.press('Backspace');
    await sleep(500);

    // Наивный рендер 10 000 строк
    await select(page, 'sort', 'none');
    await select(page, 'size', 10_000);
    prev = await info(page);
    await page.click(T('gen'));
    await waitInfo(page, 'рендер', prev);
    prev = await info(page);
    await select(page, 'render', 'naive');
    await waitInfo(page, 'рендер', prev);
    r.naive10k = await infoMs(page, 'рендер');
    const n = await page.$$eval('.vt-row', (rows) => rows.length);
    assert(n === 10_000, `naive отрисовал ${n} строк`);
  });

  // ── Live feed ──
  await step('feed', async () => {
    await tab(page, 2);
    for (const strategy of ['raf', 'per-event']) {
      await select(page, 'rate', 20_000);
      await select(page, 'format', 'binary');
      await select(page, 'strategy', strategy);
      await page.click(T('toggle'));
      await sleep(4000);
      const text = await info(page);
      const num = (k) => Number((text.match(new RegExp(`${k}: ([\\d\\s]+)`))?.[1] ?? 'NaN').replace(/\s/g, ''));
      const recv = num('принято/с');
      const upd = num('обновлений UI/с');
      const fps = await hudFps(page);
      const lag = num('задержка e2e');
      r[`feed_${strategy}`] = `${upd} upd/s, ${fps} fps, recv ${recv}/s, lag ${lag} ms`;
      const firstId = await page.$eval('.feed-row span', (el) => el.textContent);
      assert(firstId && Number(firstId) > 0, 'лента пустая');
      // per-event может не успевать — это ожидаемый результат эксперимента, а не ошибка.
      if (strategy === 'raf') assert(recv > 10_000, `raf: принято/с = ${recv}`);
      await page.click(T('toggle'));
      await sleep(500);
    }
  });

  // ── Вычисления ──
  await step('compute', async () => {
    await tab(page, 3);
    await select(page, 'n', 1_000_000);
    for (const mode of ['main', 'worker-clone', 'worker-transfer']) {
      await page.click(T('gen'));
      await page.waitForFunction((s) => !document.querySelector(s)?.disabled, {}, `[data-mode="${mode}"]`);
      const rows = await page.$$eval('table.results tbody tr', (x) => x.length);
      await page.click(`[data-mode="${mode}"]`);
      await page.waitForFunction((n) => document.querySelectorAll('table.results tbody tr').length > n, { timeout: 60_000 }, rows);
      const freeze = await page.$eval('table.results tbody tr td:nth-child(6)', (el) => el.textContent);
      r[`freeze_${mode}`] = freeze;
    }
    const disabled = await page.$eval('[data-mode="main"]', (b) => b.disabled);
    assert(disabled, 'после transfer буферы detached — кнопки должны быть выключены');
  });

  if (errors.length) {
    failures++;
    r.errors = errors.slice(0, 3).join(' | ');
    console.error(`  ✗ ${lab} console errors: ${r.errors}`);
  }
  results.push(r);
  await page.close();
}

await browser.close();
console.log();
console.table(results);
if (failures) {
  console.error(`\n${failures} провал(ов)`);
  process.exit(1);
}
console.log('\nВсе проверки пройдены');
