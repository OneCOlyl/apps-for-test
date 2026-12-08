// Клиент HTTP API lab-runner (backends/lab-runner/main.go). nginx отдаёт его same-origin по /runner/.
import { HttpClient } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import { Observable } from 'rxjs';

export const IMPLS = ['go', 'node', 'java', 'rust'] as const;
export type Impl = (typeof IMPLS)[number];
export type Via = 'direct' | 'gateway';
export type RunStatus = 'running' | 'stopping' | 'passed' | 'failed' | 'stopped';

export interface Param {
  readonly name: string;
  readonly default: string;
  readonly help: string;
}

export interface Scenario {
  readonly name: string;
  readonly description: string;
  readonly params: readonly Param[];
}

export interface ImplStatus {
  readonly impl: Impl;
  readonly up: boolean;
  /** max(id) в БД реализации */
  readonly accounts: number;
}

export interface Summary {
  readonly requests: number;
  readonly rps: number;
  readonly failed_rate: number;
  readonly checks_passed: number;
  readonly checks_failed: number;
  readonly p50_ms: number;
  readonly p95_ms: number;
  readonly p99_ms: number;
  readonly max_ms: number;
  readonly p99_by_name_ms?: Readonly<Record<string, number>>;
}

export interface Run {
  readonly id: string;
  readonly scenario: string;
  readonly impl: Impl;
  readonly via: Via;
  readonly params: Readonly<Record<string, string>>;
  readonly status: RunStatus;
  readonly exit_code: number;
  readonly started_at: string;
  readonly finished_at?: string;
  readonly summary?: Summary;
}

export interface StartRequest {
  readonly scenario: string;
  readonly impl: Impl;
  readonly via: Via;
  readonly params: Readonly<Record<string, string>>;
}

export interface DbStats {
  readonly accounts: number;
  readonly total_balance: number;
  readonly negative: number;
  readonly transfers: number;
}

export interface SeedResult {
  readonly impl: Impl;
  readonly accounts: number;
  readonly took_ms: number;
}

/** Тот же белый список, что в lab-runner: значения уходят в `k6 -e`. */
export const PARAM_RE = /^[0-9a-z.]{1,16}$/;

export const isActive = (r: Run): boolean => r.status === 'running' || r.status === 'stopping';

@Service()
export class RunnerApi {
  private readonly http = inject(HttpClient);
  private readonly base = '/runner';

  scenarios(): Observable<Scenario[]> {
    return this.http.get<Scenario[]>(`${this.base}/scenarios`);
  }

  impls(): Observable<ImplStatus[]> {
    return this.http.get<ImplStatus[]>(`${this.base}/impls`);
  }

  runs(): Observable<Run[]> {
    return this.http.get<Run[]>(`${this.base}/runs`);
  }

  start(req: StartRequest): Observable<Run> {
    return this.http.post<Run>(`${this.base}/runs`, req);
  }

  stop(id: string): Observable<unknown> {
    return this.http.post(`${this.base}/runs/${encodeURIComponent(id)}/stop`, null);
  }

  seed(impl: Impl, n: number): Observable<SeedResult> {
    return this.http.post<SeedResult>(`${this.base}/seed`, { impl, n });
  }

  stats(impl: Impl): Observable<DbStats> {
    return this.http.get<DbStats>(`${this.base}/stats`, { params: { impl } });
  }

  /**
   * Лог прогона по SSE: сначала накопленные строки, затем live. Завершается событием `end`.
   * Отписка закрывает EventSource. Без явного close() браузер переподключался бы бесконечно.
   */
  logs(id: string): Observable<string> {
    return new Observable<string>((sub) => {
      const es = new EventSource(`${this.base}/runs/${encodeURIComponent(id)}/logs`);
      es.onmessage = (e: MessageEvent<string>) => sub.next(e.data);
      es.addEventListener('end', () => {
        es.close();
        sub.complete();
      });
      es.onerror = () => {
        es.close();
        sub.error(new Error('поток лога оборвался'));
      };
      return () => es.close();
    });
  }
}

/** Текст ошибки из ответа lab-runner (`{"error": "..."}`) или транспорта. */
export function errorText(err: unknown): string {
  const e = err as { error?: { error?: string }; status?: number; message?: string };
  if (e?.error?.error) return e.error.error;
  if (e?.status === 0 || e?.status === 502) return 'lab-runner недоступен';
  return e?.message ?? String(err);
}
