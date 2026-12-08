# High-Load Lab

Учебный полигон для высоконагруженных систем. Один и тот же сервис реализован на **четырёх языках**
по единому контракту и работает в одинаковых условиях (одинаковые лимиты CPU/RAM, одна БД, одни тесты).
Поэтому теорию можно проверять экспериментом и сравнивать языки честно.

```
                 ┌──────────── k6 (нагрузка) ─────────────┐
                 │                                         │
                 ▼                                         ▼
        gateway (nginx, LB)  ──►  payments-go   ┐    напрямую в сервис
             :18088               payments-node ├──► PostgreSQL 17
                                  payments-java │     (БД на каждый язык)
                                  payments-rust ┘
                                        │
        Prometheus ◄── метрики сервисов, k6, cAdvisor (CPU/RAM), postgres-exporter
             │
          Grafana :3000  — дашборд «High-Load Lab»
```

| Реализация | Стек | Модель конкурентности |
|---|---|---|
| `backends/payments-go` | net/http, pgx, client_golang | goroutine на запрос, M:N scheduler |
| `backends/payments-node` | Fastify, pg, prom-client, node:cluster | event loop, N процессов |
| `backends/payments-java` | Spring Boot 3.5, JDBC/Hikari, Micrometer, JDK 25 | virtual threads |
| `backends/payments-rust` | axum, sqlx, tokio | async/await, work-stealing runtime |

Контракт: [`contracts/payments.openapi.yaml`](contracts/payments.openapi.yaml). Домен — платёжная система:
счета, переводы с идемпотентностью, инварианты (деньги не создаются и не исчезают).

## Быстрый старт

Нужны только Docker и make. Локальные Go/Node/Java/Rust не требуются: всё собирается в контейнерах.

Всё сразу — одной командой:

```bash
make start                 # БД + 4 сервиса + gateway + мониторинг + веб; пустые БД засеиваются (N=100000)
make down                  # остановить (данные сохраняются)
```

По шагам:

```bash
make up IMPL=go            # инфраструктура + сервис на Go (или node|java|rust|all)
make seed IMPL=go N=1000000  # миллион счетов за пару секунд
make smoke IMPL=go         # проверка контракта
make load IMPL=go RATE=5000 DURATION=1m
make web                   # хаб + теория + код + лаборатории → http://localhost:18090
open http://localhost:3000 # Grafana → дашборд High-Load Lab
```

`make help` — список всех команд. **Как пользоваться приложениями** (Console, Grafana, теория, код,
Frontend Lab) — в гайде со скриншотами: [docs/GUIDE.md](docs/GUIDE.md), в браузере — http://localhost:18090/guide/.
Устройство кода и обоснование решений — в [docs/CODE.md](docs/CODE.md), в браузере — http://localhost:18090/code/
(документация + все исходники с подсветкой).

## Тестовое поле

| Команда | Что проверяет |
|---|---|
| `make smoke` | контракт: коды ответов, идемпотентность, сохранение суммы денег |
| `make load RATE=…` | стабильный RPS (open model): latency и ошибки под нагрузкой |
| `make stress MAX_RATE=…` | ступенчатый рост RPS: где точка насыщения |
| `make spike RATE=…` | всплеск ×10: выдержит ли сервис и как быстро восстановится |
| `make race HOT=2 VUS=300` | гонки на горячих строках: без минусов, без deadlock, деньги сохраняются |
| `make idempotency DUP=50` | один ключ шлётся 50 раз параллельно: ровно один перевод |
| `make bench RATE=…` | одинаковый `load` по всем языкам по очереди |
| `make scale IMPL=go REPLICAS=4` + `VIA=gateway` | горизонтальное масштабирование за nginx |
| `make stats` | инварианты прямо из БД |

Ручки для экспериментов (через переменные окружения или `.env`):

| Переменная | По умолчанию | Что меняет |
|---|---|---|
| `SVC_CPUS` / `SVC_MEMORY` | `2` / `1g` | лимиты каждого сервиса |
| `DB_POOL_SIZE` | `32` | размер пула соединений к БД (на контейнер) |
| `NODE_WORKERS` | `2` | число процессов Node (cluster) |
| `PG_SYNC_COMMIT` | `on` | `off` = быстрее, но можно потерять последние транзакции при крэше |
| `PG_MAX_CONNECTIONS`, `PG_CPUS` | `500`, `4` | ресурсы Postgres |
| `GATEWAY_PORT` | `18088` | порт nginx на хосте |

Пример: `SVC_CPUS=1 DB_POOL_SIZE=8 make up IMPL=all`. Постоянные настройки — в `.env` (шаблон `.env.example`).

## Теория + эксперименты

Каждый модуль: коротко теория, затем эксперимент на полигоне и вопросы для самопроверки.
Веб-версия тех же модулей: `make web` → http://localhost:18090/theory/. У каждого модуля переключатель «как пятикласснику / для специалиста» и ссылки на первоисточники.

1. [Latency, throughput, закон Литтла, перцентили](docs/theory/01-latency-throughput.md)
2. [Пулы соединений и узкие места](docs/theory/02-connection-pools.md)
3. [Конкурентность: гонки, блокировки, deadlock](docs/theory/03-concurrency-locks.md)
4. [Идемпотентность и повторы](docs/theory/04-idempotency.md)
5. [Горизонтальное масштабирование и балансировка](docs/theory/05-horizontal-scaling.md)
6. [Модели конкурентности языков: сравнение](docs/theory/06-runtimes-compared.md)
7. [Лимиты ОС: файловые дескрипторы, backlog, порты](docs/theory/07-os-limits.md): разбор реального бага с полигона

Дальше по плану (см. [roadmap](docs/ROADMAP.md)): кэш (Redis), очереди (Kafka/Redpanda), шардирование,
репликация чтения, rate limiting, circuit breaker, outbox/saga, frontend-дашборд.

## Структура

```
compose.yaml              вся система
Makefile                  точка входа
contracts/                OpenAPI-контракт
backends/payments-*/      реализации
frontends/                хаб, Console, сайты теории, кода и гайда, Frontend Lab (6 фреймворков)
infra/                    postgres, nginx, prometheus, grafana
loadtest/k6/              сценарии нагрузки
docs/GUIDE.md, docs/guide/ гайд по приложениям и его скриншоты
docs/theory/              учебные модули
scripts/gen-dashboard.py  генератор Grafana-дашборда
docs/CODE.md              документация по коду: как устроено и почему так
```

Чтобы добавить новый язык: реализуй контракт, отдай метрики `http_requests_total{route,status}`,
`http_request_duration_seconds{route}` (те же бакеты) и `db_pool_in_use`, добавь сервис в `compose.yaml`,
БД в `infra/postgres/init.sql` и цель в `infra/prometheus/prometheus.yml`. Затем прогони `make smoke`.
