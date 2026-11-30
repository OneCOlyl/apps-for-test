import { ChangeDetectionStrategy, Component, ElementRef, computed, signal, viewChild } from '@angular/core';
import {
  AccountTable, NAIVE_LIMIT, ROW_HEIGHT, TABLE_SIZES, VIEWPORT_HEIGHT, computeWindow, debounce, fmtBytes, fmtMoney,
  fmtMs, fmtNum, type Row, type SortDir, type StorageMode,
} from '@lab/core';
import { hud } from './hud';
import { InfoLine } from './info-line';

@Component({
  selector: 'lab-table-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InfoLine],
  template: `
    <div class="lab-controls">
      <label>Строк<select data-t="size" (change)="size.set(+$any($event.target).value)">
        @for (s of sizes; track s) { <option [value]="s" [selected]="s === size()">{{ fmtNum(s) }}</option> }
      </select></label>
      <label>Хранение<select data-t="storage" (change)="storage.set($any($event.target).value)">
        <option value="columnar">columnar</option><option value="objects">objects</option></select></label>
      <label>Рендер<select data-t="render" (change)="onRender($any($event.target).value)">
        <option value="virtual">virtual</option><option value="naive">naive</option></select></label>
      <button class="primary" data-t="gen" (click)="generate()">Сгенерировать</button>
      <label>Сортировка<select data-t="sort" (change)="sort.set($any($event.target).value); applyView('sort ' + sort())">
        <option value="none">нет</option><option value="asc">баланс ↑</option><option value="desc">баланс ↓</option></select></label>
      <label>Баланс от, ₽<input data-t="min" type="number" min="0" placeholder="0" (input)="onMin($any($event.target).value)" /></label>
      <label class="inline"><input data-t="deb" type="checkbox" [checked]="useDebounce()" (change)="useDebounce.set($any($event.target).checked)" /> debounce 250 мс</label>
    </div>
    <lab-info [info]="info()" />
    <div class="vt-head"><span>#</span><span>id</span><span>владелец</span><span class="c-bal">баланс</span></div>
    <div #vp class="vt-viewport" [style.height.px]="viewportHeight" (scroll)="onScroll(vp.scrollTop)">
      <div class="vt-spacer" [style.height.px]="view().height">
        <div class="vt-rows" [style.transform]="render() === 'virtual' ? 'translateY(' + view().offsetY + 'px)' : null"
             [style.position]="render() === 'naive' ? 'static' : null">
          <!-- track $index: DOM-узел привязан к позиции, при скролле меняется только текст (как пул в Vanilla).
               track r.i пересоздавал бы строки, уходящие за край окна. -->
          @for (r of view().list; track $index) {
            <div class="vt-row">
              <span class="c-idx">{{ r.i + 1 }}</span><span class="c-id">{{ r.row.id }}</span>
              <span class="c-owner">{{ r.row.owner }}</span><span class="c-bal">{{ fmtMoney(r.row.balance) }}</span>
            </div>
          }
        </div>
      </div>
    </div>
  `,
})
export class TableTab {
  protected readonly sizes = TABLE_SIZES;
  protected readonly viewportHeight = VIEWPORT_HEIGHT;
  protected readonly fmtNum = fmtNum;
  protected readonly fmtMoney = fmtMoney;

  protected readonly size = signal(100_000);
  protected readonly storage = signal<StorageMode>('columnar');
  protected readonly render = signal<'virtual' | 'naive'>('virtual');
  protected readonly sort = signal<SortDir>('none');
  protected readonly useDebounce = signal(true);
  private readonly scrollTop = signal(0);
  // equal: () => false — таблица мутирует «вид» на месте; сигнал должен срабатывать с тем же объектом.
  private readonly table = signal<AccountTable | null>(null, { equal: () => false });
  private readonly stats = signal<Record<string, string>>({});
  private minBalance = 0;
  private readonly vp = viewChild.required<ElementRef<HTMLDivElement>>('vp');

  protected readonly info = computed<Record<string, string> | string>(() => {
    const t = this.table();
    if (!t) return 'Нажми «Сгенерировать»';
    return {
      ...this.stats(),
      'строк в виде': fmtNum(t.length) + (this.render() === 'naive' && t.length > NAIVE_LIMIT ? ` (naive: первые ${fmtNum(NAIVE_LIMIT)})` : ''),
    };
  });

  protected readonly view = computed(() => {
    const t = this.table();
    const list: { i: number; row: Row }[] = [];
    if (!t) return { list, offsetY: 0, height: null as number | null };
    if (this.render() === 'virtual') {
      const w = computeWindow(this.scrollTop(), VIEWPORT_HEIGHT, ROW_HEIGHT, t.length);
      for (let i = w.start; i < w.end; i++) list.push({ i, row: t.row(i) });
      return { list, offsetY: w.offsetY, height: w.totalHeight as number | null };
    }
    const n = Math.min(t.length, NAIVE_LIMIT);
    for (let i = 0; i < n; i++) list.push({ i, row: t.row(i) });
    return { list, offsetY: 0, height: null };
  });

  private measure(label: string) {
    const t0 = performance.now();
    hud.measureRender(label, t0).then((ms) => this.stats.update((s) => ({ ...s, рендер: fmtMs(ms) })));
  }

  protected applyView(label: string) {
    const t = this.table();
    if (!t) return;
    const ms = t.applyView({ sort: this.sort(), minBalance: this.minBalance });
    this.vp().nativeElement.scrollTop = 0;
    this.scrollTop.set(0);
    this.stats.update((s) => ({ ...s, 'фильтр+сортировка': fmtMs(ms) }));
    this.table.set(t);
    this.measure(label);
  }

  protected generate() {
    const t = AccountTable.generate(this.size(), this.storage());
    this.stats.set({ генерация: fmtMs(t.generateMs), 'память ~': fmtBytes(t.approxBytes()) });
    this.table.set(t);
    this.applyView(`generate ${fmtNum(this.size())}`);
  }

  private readonly filterDebounced = debounce(() => this.applyView('filter'), 250);
  protected onMin(v: string) {
    this.minBalance = Math.max(0, Number(v) || 0) * 100;
    this.useDebounce() ? this.filterDebounced() : this.applyView('filter');
  }
  protected onRender(v: 'virtual' | 'naive') {
    this.render.set(v);
    this.vp().nativeElement.scrollTop = 0;
    this.scrollTop.set(0);
    this.measure(v);
  }
  protected onScroll(top: number) {
    if (this.render() === 'virtual') this.scrollTop.set(top);
  }
}
