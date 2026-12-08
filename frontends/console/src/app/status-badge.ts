import { Component, computed, input } from '@angular/core';
import { TuiBadge, TuiStatus } from '@taiga-ui/kit';
import { RunStatus } from './runner.api';

const VIEW: Record<RunStatus, { label: string; appearance: string }> = {
  running: { label: 'идёт', appearance: 'info' },
  stopping: { label: 'останавливается', appearance: 'warning' },
  passed: { label: 'успех', appearance: 'positive' },
  failed: { label: 'провал', appearance: 'negative' },
  stopped: { label: 'остановлен', appearance: 'neutral' },
};

@Component({
  selector: 'app-status-badge',
  imports: [TuiBadge, TuiStatus],
  template: `<span tuiBadge tuiStatus size="m" [appearance]="view().appearance">{{ view().label }}</span>`,
})
export class StatusBadge {
  readonly status = input.required<RunStatus>();
  protected readonly view = computed(() => VIEW[this.status()]);
}
