// История прогонов: строка = прогон, клик открывает его итоги и лог.
import { DatePipe, DecimalPipe, KeyValuePipe, PercentPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { TuiTable } from '@taiga-ui/addon-table';
import { TuiLink, TuiTitle } from '@taiga-ui/core';
import { ConsoleStore } from './console.store';
import { Run } from './runner.api';
import { StatusBadge } from './status-badge';

@Component({
  selector: 'app-run-history',
  imports: [DatePipe, DecimalPipe, KeyValuePipe, PercentPipe, StatusBadge, TuiLink, TuiTable, TuiTitle],
  template: `
    <h2 tuiTitle>История прогонов</h2>
    @if (store.runs().length) {
      <div class="table-scroll">
        <table tuiTable size="s" class="history" data-t="history">
          <thead>
            <tr>
              <th tuiTh>начат</th>
              <th tuiTh>сценарий</th>
              <th tuiTh>impl</th>
              <th tuiTh>параметры</th>
              <th tuiTh>статус</th>
              <th tuiTh class="num">RPS</th>
              <th tuiTh class="num">p95, ms</th>
              <th tuiTh class="num">p99, ms</th>
              <th tuiTh class="num">ошибки</th>
              <th tuiTh class="num">длит.</th>
            </tr>
          </thead>
          <tbody tuiTbody>
            @for (r of store.runs(); track r.id) {
              <tr [class.selected]="r.id === store.selected()?.id" (click)="store.select(r.id)">
                <td tuiTd>
                  <button tuiLink type="button" [attr.aria-label]="'Открыть прогон ' + r.id" (click)="store.select(r.id)">
                    {{ r.started_at | date: 'dd.MM HH:mm:ss' }}
                  </button>
                </td>
                <td tuiTd>{{ r.scenario }}</td>
                <td tuiTd>{{ r.impl }}{{ r.via === 'gateway' ? ' · gw' : '' }}</td>
                <td tuiTd class="params">
                  @for (p of r.params | keyvalue; track p.key) {
                    <span>{{ p.key }}={{ p.value }}</span>
                  }
                </td>
                <td tuiTd><app-status-badge [status]="r.status" /></td>
                <td tuiTd class="num">{{ r.summary ? (r.summary.rps | number: '1.0-0') : '—' }}</td>
                <td tuiTd class="num">{{ r.summary ? (r.summary.p95_ms | number: '1.0-1') : '—' }}</td>
                <td tuiTd class="num">{{ r.summary ? (r.summary.p99_ms | number: '1.0-1') : '—' }}</td>
                <td tuiTd class="num" [class.bad]="(r.summary?.failed_rate ?? 0) > 0.01">
                  {{ r.summary ? (r.summary.failed_rate | percent: '1.0-2') : '—' }}
                </td>
                <td tuiTd class="num">{{ duration(r) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else {
      <p class="hint">{{ store.loaded() ? 'Пока пусто.' : 'Загрузка…' }}</p>
    }
  `,
  host: { class: 'card stack' },
})
export class RunHistory {
  protected readonly store = inject(ConsoleStore);

  protected duration(r: Run): string {
    if (!r.finished_at) return '—';
    const s = Math.round((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000);
    return s < 60 ? `${s} с` : `${Math.floor(s / 60)} мин ${s % 60} с`;
  }
}
