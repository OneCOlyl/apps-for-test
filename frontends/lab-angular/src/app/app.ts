import { ChangeDetectionStrategy, Component, effect, signal } from '@angular/core';
import { FRAMEWORKS, TABS, type TabId } from '@lab/core';
import { TableTab } from './table-tab';
import { FeedTab } from './feed-tab';
import { ComputeTab } from './compute-tab';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TableTab, FeedTab, ComputeTab],
  template: `
    <div class="lab">
      <header class="lab-header">
        <h1>Frontend Lab · Angular</h1>
        <nav class="lab-switch">
          <a class="home" href="/">← хаб</a>
          @for (f of frameworks; track f.id) { <a [href]="'/' + f.id + '/'" [class.active]="f.id === 'angular'">{{ f.title }}</a> }
        </nav>
      </header>
      <nav class="lab-tabs">
        @for (t of tabs; track t.id) {
          <button class="lab-tab" [class.active]="tab() === t.id" (click)="tab.set(t.id)">{{ t.title }}</button>
        }
      </nav>
      <section class="lab-panel">
        @switch (tab()) {
          @case ('table') { <lab-table-tab /> }
          @case ('feed') { <lab-feed-tab /> }
          @default { <lab-compute-tab /> }
        }
      </section>
    </div>
  `,
})
export class App {
  protected readonly frameworks = FRAMEWORKS;
  protected readonly tabs = TABS;
  protected readonly tab = signal<TabId>((location.hash.slice(1) as TabId) || 'table');
  constructor() {
    effect(() => (location.hash = this.tab()));
  }
}
