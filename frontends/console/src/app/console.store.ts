// Состояние пульта: сценарии, живые реализации, история прогонов и выбранный прогон.
import { Service, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TuiNotificationService } from '@taiga-ui/core';
import { EMPTY, Observable, Subject, catchError, merge, retry, switchMap, tap, timer } from 'rxjs';
import { Run, RunnerApi, Scenario, StartRequest, errorText, isActive } from './runner.api';

const RUNS_POLL_MS = 2_000;
const IMPLS_POLL_MS = 5_000;

@Service()
export class ConsoleStore {
  private readonly api = inject(RunnerApi);
  private readonly notifications = inject(TuiNotificationService);
  private readonly reload$ = new Subject<void>();

  /** false — последний запрос к lab-runner не прошёл. */
  readonly online = signal(true);

  readonly scenarios = toSignal(this.api.scenarios().pipe(retry({ delay: 3_000 })), {
    initialValue: [] as Scenario[],
  });

  readonly impls = toSignal(
    timer(0, IMPLS_POLL_MS).pipe(switchMap(() => this.poll(this.api.impls()))),
    { initialValue: null },
  );

  /** Новые сверху, как отдаёт lab-runner. Опрос раз в 2 с: статус и итоги приходят без перезагрузки. */
  private readonly polledRuns = toSignal(
    merge(timer(0, RUNS_POLL_MS), this.reload$).pipe(switchMap(() => this.poll(this.api.runs()))),
    { initialValue: null },
  );
  readonly runs = computed(() => this.polledRuns() ?? []);
  readonly loaded = computed(() => this.polledRuns() !== null);

  readonly active = computed(() => this.runs().find(isActive) ?? null);

  private readonly selectedId = signal<string | null>(null);
  /** Явно выбранный прогон, иначе — последний. */
  readonly selected = computed(() => {
    const id = this.selectedId();
    return (id && this.runs().find((r) => r.id === id)) || this.runs()[0] || null;
  });

  select(id: string): void {
    this.selectedId.set(id);
  }

  start(req: StartRequest): Observable<Run> {
    return this.api.start(req).pipe(
      tap((run) => {
        this.selectedId.set(run.id);
        this.reload$.next();
      }),
    );
  }

  stop(id: string): Observable<unknown> {
    return this.api.stop(id).pipe(tap(() => this.reload$.next()));
  }

  refresh(): void {
    this.reload$.next();
  }

  notifyError(label: string, err: unknown): void {
    this.notifications.open(errorText(err), { label, appearance: 'negative' }).subscribe();
  }

  notify(label: string, text: string): void {
    this.notifications.open(text, { label, appearance: 'positive' }).subscribe();
  }

  /** Ошибка опроса не стирает последние данные: показываем их и флаг «нет связи». */
  private poll<T>(req: Observable<T>): Observable<T> {
    return req.pipe(
      tap(() => this.online.set(true)),
      catchError(() => {
        this.online.set(false);
        return EMPTY;
      }),
    );
  }
}
