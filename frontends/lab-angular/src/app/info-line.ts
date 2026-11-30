import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'lab-info',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'lab-info', 'data-t': 'info' },
  template: `
    @if (text(); as t) {
      {{ t }}
    } @else {
      @for (e of entries(); track e[0]) {
        <span>{{ e[0] }}: <b>{{ e[1] }}</b></span>
      }
    }
  `,
})
export class InfoLine {
  readonly info = input.required<Record<string, string> | string>();
  protected readonly text = computed(() => (typeof this.info() === 'string' ? (this.info() as string) : null));
  protected readonly entries = computed(() => {
    const i = this.info();
    return typeof i === 'string' ? [] : Object.entries(i);
  });
}
