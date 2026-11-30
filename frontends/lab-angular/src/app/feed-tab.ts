import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { FEED_RATES, FeedClient, FeedState, fmtMoney, fmtMs, fmtNum, type FeedFormat, type FeedStrategy } from '@lab/core';
import { hud } from './hud';
import { InfoLine } from './info-line';

@Component({
  selector: 'lab-feed-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InfoLine],
  template: `
    <div class="lab-controls">
      <label>Событий/с<select data-t="rate" (change)="rate.set(+$any($event.target).value); reconnect()">
        @for (r of rates; track r) { <option [value]="r" [selected]="r === rate()">{{ fmtNum(r) }}</option> }
      </select></label>
      <label>Формат<select data-t="format" (change)="format.set($any($event.target).value); reconnect()">
        <option value="json">json</option><option value="binary">binary</option></select></label>
      <label>Стратегия<select data-t="strategy" (change)="strategy.set($any($event.target).value); reconnect()">
        <option value="per-event">per-event</option><option value="per-message">per-message</option><option value="raf" selected>raf</option></select></label>
      <button class="primary" data-t="toggle" (click)="toggle()">{{ connected() ? 'Отключиться' : 'Подключиться' }}</button>
    </div>
    <lab-info [info]="info()" />
    <div class="feed-grid">
      <div>
        <div class="feed-head"><span>id</span><span>from</span><span>to</span><span style="text-align:right">сумма</span><span style="text-align:right">возраст</span></div>
        <div data-t="list">
          @for (e of latest(); track e.id) {
            <div class="feed-row">
              <span>{{ e.id }}</span><span>{{ e.from }}</span><span>{{ e.to }}</span>
              <span class="amt">{{ fmtMoney(e.amount) }}</span><span class="age">{{ now() - round(e.ts) }} ms</span>
            </div>
          }
        </div>
      </div>
      <div>
        <div class="hot-row" style="color:var(--muted);font-size:12px"><span>счёт</span><span>событий</span><span style="text-align:right">нетто</span></div>
        <div data-t="hot">
          @for (t of top(); track $index) {
            <div class="hot-row">
              <span>#{{ t.id }}</span><span>{{ fmtNum(t.count) }}</span>
              <span class="net" [class.pos]="t.net >= 0" [class.neg]="t.net < 0">{{ fmtMoney(t.net) }}</span>
            </div>
          }
        </div>
      </div>
    </div>
    <p class="lab-note">Angular (zoneless + signals): set() лишь помечает компонент «грязным», проверка изменений планируется один раз — per-event схлопывается.</p>
  `,
})
export class FeedTab {
  protected readonly rates = FEED_RATES;
  protected readonly fmtNum = fmtNum;
  protected readonly fmtMoney = fmtMoney;
  protected readonly round = Math.round;

  protected readonly rate = signal(1000);
  protected readonly format = signal<FeedFormat>('json');
  protected readonly strategy = signal<FeedStrategy>('raf');
  protected readonly connected = signal(false);
  protected readonly info = signal<Record<string, string>>({});
  private readonly feed = new FeedState(50);
  protected readonly latest = signal(this.feed.latest);
  protected readonly top = signal(this.feed.topHot(10));
  protected readonly now = signal(Date.now());
  private want = false;

  private readonly client = new FeedClient(
    (events) => {
      this.feed.apply(events);
      this.latest.set(this.feed.latest);
      this.top.set(this.feed.topHot(10));
      this.now.set(Date.now());
    },
    (up) => this.connected.set(up),
  );

  constructor() {
    let prev = { received: 0, updates: 0, at: performance.now() };
    const timer = setInterval(() => {
      const t = performance.now();
      const dt = (t - prev.at) / 1000;
      const recvPs = (this.client.received - prev.received) / dt;
      const updPs = (this.feed.updates - prev.updates) / dt;
      prev = { received: this.client.received, updates: this.feed.updates, at: t };
      this.info.set({
        'принято/с': fmtNum(recvPs), 'обновлений UI/с': fmtNum(updPs), 'задержка e2e': `${this.feed.lastLatencyMs} ms`,
        'разбор (всего)': fmtMs(this.client.decodeMs), 'сервер dropped': fmtNum(this.client.server?.dropped ?? 0), всего: fmtNum(this.feed.applied),
      });
      hud.set('feed recv/s', recvPs);
      hud.set('UI updates/s', updPs);
    }, 1000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      this.client.disconnect();
      hud.delete('feed recv/s');
      hud.delete('UI updates/s');
    });
  }

  private connect() {
    this.feed.reset();
    this.client.connect(this.rate(), this.format(), this.strategy());
  }
  protected toggle() {
    this.want ? this.client.disconnect() : this.connect();
    this.want = !this.want;
  }
  protected reconnect() {
    if (this.want) this.connect();
  }
}
