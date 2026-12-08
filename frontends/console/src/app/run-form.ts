// Запуск сценария k6: сценарий, реализация, маршрут (напрямую / через gateway) и параметры.
import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TuiButton, TuiInput, TuiLabel, TuiTitle } from '@taiga-ui/core';
import { TuiButtonLoading, TuiChevron, TuiDataListWrapper, TuiSegmented, TuiSelect } from '@taiga-ui/kit';
import { ConsoleStore } from './console.store';
import { IMPLS, Impl, PARAM_RE, Via } from './runner.api';

const VIAS: readonly Via[] = ['direct', 'gateway'];

@Component({
  selector: 'app-run-form',
  imports: [FormsModule, TuiButton, TuiButtonLoading, TuiChevron, TuiDataListWrapper, TuiInput, TuiLabel, TuiSegmented, TuiSelect, TuiTitle],
  template: `
    <h2 tuiTitle>Новый прогон</h2>

    <tui-textfield tuiChevron [tuiTextfieldCleaner]="false">
      <label tuiLabel>Сценарий</label>
      <input tuiSelect data-t="scenario" [(ngModel)]="scenarioName" />
      <tui-data-list-wrapper *tuiDropdown [items]="scenarioNames()" />
    </tui-textfield>
    @if (scenario(); as s) {
      <p class="hint">{{ s.description }}</p>
    }

    <span class="label" id="impl-label">Реализация</span>
    <tui-segmented size="m" aria-labelledby="impl-label" [activeItemIndex]="implIndex()">
      @for (i of impls; track i) {
        <button type="button" [attr.data-t]="'impl-' + i" [disabled]="!isUp(i)" (click)="impl.set(i)">{{ i }}</button>
      }
    </tui-segmented>

    <span class="label" id="via-label">Куда бьёт k6</span>
    <tui-segmented size="m" aria-labelledby="via-label" [activeItemIndex]="vias.indexOf(via())">
      @for (v of vias; track v) {
        <button type="button" (click)="via.set(v)">{{ v === 'direct' ? 'напрямую в сервис' : 'через gateway' }}</button>
      }
    </tui-segmented>

    @for (p of scenario()?.params ?? []; track p.name) {
      <tui-textfield [invalid]="!valid(params()[p.name])">
        <label tuiLabel>{{ p.name }} — {{ p.help }}</label>
        <input
          tuiInput
          [attr.data-t]="'param-' + p.name"
          [ngModel]="params()[p.name]"
          (ngModelChange)="setParam(p.name, $event)"
        />
      </tui-textfield>
    } @empty {
      @if (scenario()) {
        <p class="hint">У сценария нет параметров.</p>
      }
    }

    <div class="actions">
      @if (store.active(); as run) {
        <button tuiButton type="button" appearance="secondary-destructive" data-t="stop" [loading]="stopping()" (click)="stop(run.id)">
          Остановить {{ run.scenario }} · {{ run.impl }}
        </button>
      } @else {
        <button tuiButton type="button" data-t="start" [disabled]="!canStart()" [loading]="starting()" (click)="start()">Запустить</button>
      }
    </div>
    @if (store.active()) {
      <p class="hint">Одновременно идёт только один прогон: параллельные тесты делят CPU и портят результаты друг друга.</p>
    } @else if (!isUp(impl())) {
      <p class="hint">Реализация {{ impl() }} не отвечает: <code>make up IMPL={{ impl() }}</code></p>
    }
  `,
  host: { class: 'card stack' },
})
export class RunForm {
  protected readonly store = inject(ConsoleStore);
  protected readonly impls = IMPLS;
  protected readonly vias = VIAS;

  protected readonly scenarioNames = computed(() => this.store.scenarios().map((s) => s.name));
  protected readonly scenarioName = linkedSignal<string | null>(() => this.scenarioNames()[0] ?? null);
  protected readonly scenario = computed(() => this.store.scenarios().find((s) => s.name === this.scenarioName()) ?? null);

  protected readonly impl = signal<Impl>('go');
  protected readonly implIndex = computed(() => IMPLS.indexOf(this.impl()));
  protected readonly via = signal<Via>('direct');

  /** Сбрасываются на значения по умолчанию при смене сценария. */
  protected readonly params = linkedSignal<Record<string, string>>(() =>
    Object.fromEntries((this.scenario()?.params ?? []).map((p) => [p.name, p.default])),
  );

  protected readonly starting = signal(false);
  protected readonly stopping = signal(false);

  protected readonly canStart = computed(
    () => !!this.scenario() && this.isUp(this.impl()) && Object.values(this.params()).every((v) => this.valid(v)),
  );

  /** Пока статус неизвестен (первый опрос), не блокируем. */
  protected isUp(impl: Impl): boolean {
    return this.store.impls()?.find((s) => s.impl === impl)?.up ?? true;
  }

  protected valid(v: string | undefined): boolean {
    return PARAM_RE.test(v ?? '');
  }

  protected setParam(name: string, value: string): void {
    this.params.update((p) => ({ ...p, [name]: value.trim() }));
  }

  protected start(): void {
    const s = this.scenario();
    if (!s) return;
    this.starting.set(true);
    this.store.start({ scenario: s.name, impl: this.impl(), via: this.via(), params: this.params() }).subscribe({
      next: () => this.starting.set(false),
      error: (e) => {
        this.starting.set(false);
        this.store.notifyError('Не удалось запустить', e);
      },
    });
  }

  protected stop(id: string): void {
    this.stopping.set(true);
    this.store.stop(id).subscribe({
      next: () => this.stopping.set(false),
      error: (e) => {
        this.stopping.set(false);
        this.store.notifyError('Не удалось остановить', e);
      },
    });
  }
}
