import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, DestroyRef, signal, viewChild } from '@angular/core';
import {
  COMPUTE_SIZES, animateJsDot, fmtBytes, fmtMoney, fmtMs, fmtNum, generateTransfers, isDetached, runCompute,
  type ComputeMode, type ComputeTiming, type Transfers,
} from '@lab/core';
import { InfoLine } from './info-line';

@Component({
  selector: 'lab-compute-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InfoLine],
  template: `
    <div class="lab-controls">
      <label>Переводов<select data-t="n" (change)="n.set(+$any($event.target).value)">
        @for (s of sizes; track s) { <option [value]="s" [selected]="s === n()">{{ fmtNum(s) }}</option> }
      </select></label>
      <button data-t="gen" (click)="generate()">Сгенерировать данные</button>
      @for (m of modes; track m.id) {
        <button class="primary" data-t="run" [attr.data-mode]="m.id" [disabled]="disabled()" (click)="run(m.id)">{{ m.title }}</button>
      }
    </div>
    <lab-info [info]="info()" />
    <div class="anim-row">
      <div class="anim-box"><div class="spinner"></div>CSS-анимация (compositor)</div>
      <div class="anim-box"><div class="js-track"><div #dot class="js-dot"></div></div>JS-анимация (main thread)</div>
    </div>
    <table class="results">
      <thead><tr><th>режим</th><th>N</th><th>всего</th><th>postMessage</th><th>вычисление</th><th>макс. фриз UI</th><th>медиана</th><th>p99</th></tr></thead>
      <tbody data-t="res">
        @for (x of results(); track $index) {
          <tr>
            <td>{{ x.mode }}</td><td>{{ fmtNum(x.n) }}</td><td>{{ fmtMs(x.totalMs) }}</td><td>{{ fmtMs(x.postMs) }}</td><td>{{ fmtMs(x.computeMs) }}</td>
            <td [class.neg]="x.maxFrameGapMs > 100" [class.pos]="x.maxFrameGapMs <= 100">{{ fmtMs(x.maxFrameGapMs) }}</td>
            <td>{{ fmtMoney(x.result.median) }}</td><td>{{ fmtMoney(x.result.p99) }}</td>
          </tr>
        }
      </tbody>
    </table>
    <p class="lab-note">Worker (transfer) передаёт буферы без копирования, но после этого данные в main thread недоступны (detached).</p>
  `,
})
export class ComputeTab {
  protected readonly sizes = COMPUTE_SIZES;
  protected readonly fmtNum = fmtNum;
  protected readonly fmtMs = fmtMs;
  protected readonly fmtMoney = fmtMoney;
  protected readonly modes: { id: ComputeMode; title: string }[] = [
    { id: 'main', title: 'Main thread' }, { id: 'worker-clone', title: 'Worker (копия)' }, { id: 'worker-transfer', title: 'Worker (transfer)' },
  ];
  protected readonly n = signal(5_000_000);
  private readonly data = signal<Transfers | null>(null, { equal: () => false });
  private readonly busy = signal(false);
  protected readonly info = signal<Record<string, string> | string>('Сначала сгенерируй данные');
  protected readonly results = signal<ComputeTiming[]>([]);
  protected readonly disabled = computed(() => {
    const d = this.data();
    return this.busy() || !d || isDetached(d);
  });
  private readonly dot = viewChild.required<ElementRef<HTMLDivElement>>('dot');

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => destroy.onDestroy(animateJsDot(this.dot().nativeElement)));
  }

  protected generate() {
    const t0 = performance.now();
    const n = this.n();
    this.data.set(generateTransfers(n));
    this.info.set({ данные: `${fmtNum(n)} переводов`, размер: fmtBytes(n * 16), сгенерировано: fmtMs(performance.now() - t0) });
  }
  protected async run(mode: ComputeMode) {
    const d = this.data();
    if (!d) return;
    this.busy.set(true);
    this.info.set(`Вычисляю (${mode})… следи за анимациями`);
    const r = await runCompute(d, mode);
    this.results.update((prev) => [r, ...prev]);
    this.busy.set(false);
    this.data.set(d);
    this.info.set(isDetached(d) ? 'Буферы переданы воркеру (detached) — сгенерируй данные снова' : 'Готово');
  }
}
