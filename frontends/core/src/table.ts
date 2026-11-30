// Данные для сценария «Таблица 1M».
// Два способа хранения — чтобы увидеть цену объектов против typed arrays.

export type StorageMode = 'objects' | 'columnar';
export type SortDir = 'none' | 'asc' | 'desc';

export interface Row {
  id: number;
  owner: string;
  balance: number; // копейки
}

const FIRST = ['Анна', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Захар', 'Ирина', 'Кирилл',
  'Лада', 'Марк', 'Нина', 'Олег', 'Полина', 'Роман', 'Софья', 'Тимур', 'Ульяна', 'Фёдор'];
const LAST = ['Иванов', 'Смирнов', 'Кузнецов', 'Попов', 'Васильев', 'Петров', 'Соколов', 'Михайлов',
  'Новиков', 'Фёдоров', 'Морозов', 'Волков', 'Алексеев', 'Лебедев', 'Семёнов', 'Егоров', 'Павлов'];

/** Имя вычисляется из id — в columnar-режиме строки не хранятся вовсе. */
export const ownerOf = (id: number): string => `${FIRST[id % FIRST.length]} ${LAST[(id * 7) % LAST.length]}`;

/** Детерминированный псевдослучайный баланс: одинаковые данные во всех фреймворках. */
function balanceOf(id: number): number {
  let x = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) % 100_000_000; // до 1 000 000,00 ₽
}

export interface ViewOptions {
  sort: SortDir;
  minBalance: number; // фильтр, копейки; 0 = без фильтра
}

/**
 * Таблица счетов + «вид» (фильтр и сортировка) поверх неё.
 * Вид — массив индексов (Uint32Array), сами данные не копируются и не двигаются.
 */
export class AccountTable {
  readonly size: number;
  readonly mode: StorageMode;
  readonly generateMs: number;
  private objects: Row[] | null = null;
  private balances: Float64Array | null = null;
  private view: Uint32Array | null = null; // null = все строки по порядку

  private constructor(size: number, mode: StorageMode) {
    this.size = size;
    this.mode = mode;
    const t0 = performance.now();
    if (mode === 'objects') {
      const arr = new Array<Row>(size);
      for (let i = 0; i < size; i++) arr[i] = { id: i + 1, owner: ownerOf(i + 1), balance: balanceOf(i + 1) };
      this.objects = arr;
    } else {
      const b = new Float64Array(size);
      for (let i = 0; i < size; i++) b[i] = balanceOf(i + 1);
      this.balances = b;
    }
    this.generateMs = performance.now() - t0;
  }

  static generate(size: number, mode: StorageMode): AccountTable {
    return new AccountTable(size, mode);
  }

  /** Число строк в текущем виде. */
  get length(): number {
    return this.view ? this.view.length : this.size;
  }

  /** i-я строка вида. В columnar-режиме объект создаётся на лету — только для видимых строк. */
  row(i: number): Row {
    const idx = this.view ? this.view[i] : i;
    if (this.objects) return this.objects[idx];
    return { id: idx + 1, owner: ownerOf(idx + 1), balance: this.balances![idx] };
  }

  private balanceAt(idx: number): number {
    return this.objects ? this.objects[idx].balance : this.balances![idx];
  }

  /** Применяет фильтр и сортировку. Возвращает затраченное время, мс. */
  applyView({ sort, minBalance }: ViewOptions): number {
    const t0 = performance.now();
    if (sort === 'none' && minBalance <= 0) {
      this.view = null;
      return performance.now() - t0;
    }
    let idx: Uint32Array;
    if (minBalance > 0) {
      const tmp = new Uint32Array(this.size);
      let n = 0;
      for (let i = 0; i < this.size; i++) if (this.balanceAt(i) >= minBalance) tmp[n++] = i;
      idx = tmp.slice(0, n);
    } else {
      idx = new Uint32Array(this.size);
      for (let i = 0; i < this.size; i++) idx[i] = i;
    }
    if (sort !== 'none') {
      const dir = sort === 'asc' ? 1 : -1;
      if (this.balances) {
        const b = this.balances;
        idx.sort((x, y) => (b[x] - b[y]) * dir);
      } else {
        const o = this.objects!;
        idx.sort((x, y) => (o[x].balance - o[y].balance) * dir);
      }
    }
    this.view = idx;
    return performance.now() - t0;
  }

  /** Грубая оценка памяти — для наглядности, не точный heap. */
  approxBytes(): number {
    if (this.objects) return this.size * (16 + 3 * 8 + 40 + 2 * 20); // объект + поля + строка owner
    return this.size * 8 + (this.view ? this.view.byteLength : 0);
  }
}
