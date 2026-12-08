// Выбранный прогон: итоговые метрики и лог k6 (SSE, live пока прогон идёт).
import { DatePipe, DecimalPipe, KeyValuePipe, PercentPipe } from '@angular/common';
import { Component, ElementRef, afterRenderEffect, computed, effect, inject, signal, viewChild } from '@angular/core';
import { TuiTitle } from '@taiga-ui/core';
import { ConsoleStore } from './console.store';
import { RunnerApi, isActive } from './runner.api';
import { StatusBadge } from './status-badge';

/** Столько же строк держит lab-runner. */
const MAX_LINES = 5_000;

@Component({
  selector: 'app-run-view',
  imports: [DatePipe, DecimalPipe, KeyValuePipe, PercentPipe, StatusBadge, TuiTitle],
  template: `
    @if (run(); as r) {
      <header class="run-head">
        <h2 tuiTitle>
          {{ r.scenario }} · {{ r.impl }} · {{ r.via }}
          <span tuiSubtitle>{{ r.id }} · начат {{ r.started_at | date: 'dd.MM HH:mm:ss' }}</span>
        </h2>
        <app-status-badge [status]="r.status" />
      </header>

      @if (r.summary; as s) {
        <dl class="metrics" data-t="summary">
          <div><dt>RPS</dt><dd>{{ s.rps | number: '1.0-0' }}</dd></div>
          <div><dt>запросов</dt><dd>{{ s.requests | number: '1.0-0' }}</dd></div>
          <div><dt>ошибки</dt><dd [class.bad]="s.failed_rate > 0.01">{{ s.failed_rate | percent: '1.0-2' }}</dd></div>
          <div><dt>p50</dt><dd>{{ s.p50_ms | number: '1.0-1' }} ms</dd></div>
          <div><dt>p95</dt><dd>{{ s.p95_ms | number: '1.0-1' }} ms</dd></div>
          <div><dt>p99</dt><dd>{{ s.p99_ms | number: '1.0-1' }} ms</dd></div>
          <div><dt>max</dt><dd>{{ s.max_ms | number: '1.0-0' }} ms</dd></div>
          <div><dt>checks</dt><dd [class.bad]="s.checks_failed > 0">{{ s.checks_passed | number: '1.0-0' }} / {{ s.checks_failed | number: '1.0-0' }} ✗</dd></div>
          @for (m of s.p99_by_name_ms ?? {} | keyvalue; track m.key) {
            <div><dt>p99 {{ m.key }}</dt><dd>{{ m.value | number: '1.0-1' }} ms</dd></div>
          }
        </dl>
      } @else if (!active()) {
        <p class="hint">Итогов нет: k6 не успел записать summary.</p>
      }

      <pre class="log" #log data-t="log" tabindex="0" aria-label="Лог k6" (scroll)="onScroll()">{{ text() }}</pre>
      @if (!text() && !active()) {
        <p class="hint">Лог пуст. lab-runner хранит логи в памяти: после его перезапуска остаются только итоги.</p>
      }
    } @else {
      <p class="hint">Прогонов ещё нет. Выбери сценарий и нажми «Запустить».</p>
    }
  `,
  host: { class: 'card stack' },
})
export class RunView {
  private readonly api = inject(RunnerApi);
  private readonly store = inject(ConsoleStore);
  protected readonly run = this.store.selected;
  protected readonly active = computed(() => {
    const r = this.run();
    return !!r && isActive(r);
  });
  private readonly runId = computed(() => this.run()?.id ?? null);

  protected readonly text = signal('');
  private readonly logEl = viewChild<ElementRef<HTMLPreElement>>('log');
  /** Прилипать к концу лога, пока пользователь не прокрутил вверх. */
  private stick = true;

  constructor() {
    // Переподключение только при смене id: смена статуса того же прогона не рвёт поток.
    effect((onCleanup) => {
      const id = this.runId();
      this.text.set('');
      this.stick = true;
      if (!id) return;
      const lines: string[] = [];
      let raf = 0;
      // Строки копятся и выводятся раз в кадр: на каждую строку перерисовывать <pre> дорого.
      const flush = () => {
        raf = 0;
        if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
        this.text.set(lines.join('\n'));
      };
      const sub = this.api.logs(id).subscribe({
        next: (line) => {
          lines.push(line);
          raf ||= requestAnimationFrame(flush);
        },
        error: () => this.store.refresh(),
        complete: () => this.store.refresh(),
      });
      onCleanup(() => {
        sub.unsubscribe();
        cancelAnimationFrame(raf);
      });
    });

    afterRenderEffect(() => {
      this.text();
      const el = this.logEl()?.nativeElement;
      if (el && this.stick) el.scrollTop = el.scrollHeight;
    });
  }

  protected onScroll(): void {
    const el = this.logEl()?.nativeElement;
    if (el) this.stick = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }
}
