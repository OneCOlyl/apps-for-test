// База реализации: пересоздать N счетов и проверить инварианты в обход сервиса.
import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TuiButton, TuiLabel, TuiTitle } from '@taiga-ui/core';
import { TuiButtonLoading, TuiInputNumber, TuiSegmented } from '@taiga-ui/kit';
import { ConsoleStore } from './console.store';
import { DbStats, IMPLS, Impl, RunnerApi } from './runner.api';

@Component({
  selector: 'app-db-panel',
  imports: [DecimalPipe, FormsModule, TuiButton, TuiButtonLoading, TuiInputNumber, TuiLabel, TuiSegmented, TuiTitle],
  template: `
    <h2 tuiTitle>База данных</h2>
    <span class="label" id="db-impl-label">Реализация</span>
    <tui-segmented size="m" aria-labelledby="db-impl-label" [activeItemIndex]="impls.indexOf(impl())">
      @for (i of impls; track i) {
        <button type="button" (click)="selectImpl(i)">{{ i }}</button>
      }
    </tui-segmented>

    <tui-textfield>
      <label tuiLabel>Счетов (по 10 000 ₽)</label>
      <input tuiInputNumber data-t="seed-n" [min]="1" [max]="10000000" [(ngModel)]="n" />
    </tui-textfield>
    <div class="actions">
      <button tuiButton type="button" appearance="secondary" size="m" data-t="seed" [disabled]="!n() || !!store.active()" [loading]="seeding()" (click)="seed()">
        Пересоздать счета
      </button>
      <button tuiButton type="button" appearance="flat" size="m" data-t="stats" [loading]="loading()" (click)="loadStats()">
        Проверить инварианты
      </button>
    </div>

    @if (stats(); as s) {
      <dl class="metrics" data-t="stats-result">
        <div><dt>счетов</dt><dd>{{ s.accounts | number: '1.0-0' }}</dd></div>
        <div><dt>переводов</dt><dd>{{ s.transfers | number: '1.0-0' }}</dd></div>
        <div><dt>сумма, ₽</dt><dd>{{ s.total_balance / 100 | number: '1.0-0' }}</dd></div>
        <div><dt>с минусом</dt><dd [class.bad]="s.negative > 0" [class.good]="s.negative === 0">{{ s.negative | number: '1.0-0' }}</dd></div>
      </dl>
      <p class="hint">
        Переводы не меняют сумму денег: сравни «сумму» до и после нагрузки. Счетов с минусом должно быть 0.
      </p>
    }
  `,
  host: { class: 'card stack' },
})
export class DbPanel {
  private readonly api = inject(RunnerApi);
  protected readonly store = inject(ConsoleStore);
  protected readonly impls = IMPLS;

  protected readonly impl = signal<Impl>('go');
  protected readonly n = signal<number | null>(100_000);
  protected readonly seeding = signal(false);
  protected readonly loading = signal(false);
  private readonly result = signal<{ impl: Impl; stats: DbStats } | null>(null);
  /** Итог показывается только для той реализации, для которой получен. */
  protected readonly stats = computed(() => {
    const r = this.result();
    return r && r.impl === this.impl() ? r.stats : null;
  });

  protected selectImpl(i: Impl): void {
    this.impl.set(i);
  }

  protected seed(): void {
    const n = this.n();
    const impl = this.impl();
    if (!n || !confirm(`Удалить все счета и переводы payments_${impl} и создать ${n.toLocaleString('ru-RU')} счетов?`)) return;
    this.seeding.set(true);
    this.api.seed(impl, n).subscribe({
      next: (r) => {
        this.seeding.set(false);
        this.store.notify('База пересоздана', `payments_${r.impl}: ${r.accounts.toLocaleString('ru-RU')} счетов за ${r.took_ms} мс`);
        this.loadStats();
      },
      error: (e) => {
        this.seeding.set(false);
        this.store.notifyError('Не удалось засеять', e);
      },
    });
  }

  protected loadStats(): void {
    const impl = this.impl();
    this.loading.set(true);
    this.api.stats(impl).subscribe({
      next: (stats) => {
        this.loading.set(false);
        this.result.set({ impl, stats });
      },
      error: (e) => {
        this.loading.set(false);
        this.store.notifyError('Не удалось получить статистику', e);
      },
    });
  }
}
