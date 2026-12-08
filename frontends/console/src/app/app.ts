import { DecimalPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { TuiLink, TuiNotification, TuiRoot } from '@taiga-ui/core';
import { TuiBadge, TuiStatus } from '@taiga-ui/kit';
import { ConsoleStore } from './console.store';
import { DbPanel } from './db-panel';
import { RunForm } from './run-form';
import { RunHistory } from './run-history';
import { RunView } from './run-view';

@Component({
  selector: 'app-root',
  imports: [DbPanel, DecimalPipe, RunForm, RunHistory, RunView, TuiBadge, TuiLink, TuiNotification, TuiRoot, TuiStatus],
  template: `
    <tui-root>
      <div class="page">
        <header class="top">
          <div>
            <h1>Console</h1>
            <nav class="links">
              <a tuiLink href="/">← хаб</a>
              <a tuiLink [href]="grafana">Grafana</a>
              <a tuiLink href="/guide/#console">как пользоваться</a>
            </nav>
          </div>
          <ul class="impls" aria-label="Реализации" data-t="impls">
            @for (s of store.impls() ?? []; track s.impl) {
              <li>
                <span tuiBadge tuiStatus size="l" [appearance]="s.up ? 'positive' : 'negative'">
                  {{ s.impl }} · {{ s.up ? (s.accounts | number: '1.0-0') + ' счетов' : 'не отвечает' }}
                </span>
              </li>
            }
          </ul>
        </header>

        @if (!store.online()) {
          <div tuiNotification appearance="negative" class="offline">
            lab-runner не отвечает. Запусти стенд: <code>make start</code>, затем проверь <code>make ps</code>.
          </div>
        }

        <div class="grid">
          <div class="side">
            <app-run-form />
            <app-db-panel />
          </div>
          <app-run-view />
        </div>
        <app-run-history />
      </div>
    </tui-root>
  `,
})
export class App {
  protected readonly store = inject(ConsoleStore);
  /** Grafana на том же хосте, порт 3000. */
  protected readonly grafana = `${location.protocol}//${location.hostname}:3000`;
}
