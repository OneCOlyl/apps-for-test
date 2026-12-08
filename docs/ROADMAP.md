# Roadmap полигона

Каждый пункт — новый модуль: инфраструктура в `compose.yaml`, код во всех языках, сценарий k6,
теория в `docs/theory/`.

## Фаза 1 — база (готово)
- [x] Единый контракт, 4 реализации (Go, Node, Java, Rust)
- [x] Postgres, Prometheus, Grafana, cAdvisor, postgres-exporter, nginx-gateway
- [x] k6: smoke, load, stress, spike, race, idempotency
- [x] Модули 01–06

## Фаза 2 — данные и кэш
- [ ] **Redis**: cache-aside для `GET /accounts/{id}`, инвалидация, cache stampede (singleflight / lock)
- [ ] **Rate limiting**: token bucket в Redis, `429`, лимиты на клиента
- [ ] **PgBouncer**: transaction pooling, 10 000 клиентских соединений против 50 серверных
- [ ] **Реплики чтения**: streaming replication, replication lag, read-your-writes

## Фаза 3 — асинхронность
- [ ] **Kafka / Redpanda**: события `TransferCompleted`, consumer groups, партиции, порядок
- [ ] **Transactional outbox**: атомарная запись в БД + публикация события
- [ ] **Saga**: перевод между «банками» (двумя сервисами), компенсации
- [ ] **Backpressure**: очередь переполнена — что делать продюсеру

## Фаза 4 — масштаб данных
- [ ] **Шардирование**: счета по `id % N` в нескольких Postgres, кросс-шардовые переводы
- [ ] **Партиционирование** `transfers` по времени, 100M+ строк
- [ ] **ClickHouse**: аналитика по переводам

## Фаза 5 — отказоустойчивость
- [ ] Circuit breaker, retry с jitter, таймауты, bulkhead
- [ ] Chaos: `tc netem` (задержки/потери), убийство реплик, падение БД
- [ ] Graceful shutdown под нагрузкой (zero-downtime deploy)
- [ ] OpenTelemetry tracing (Tempo/Jaeger)

## Фаза 6 — UI
- [x] Angular-дашборд в `frontends/console` (Taiga UI): запуск сценариев, live-лог, история прогонов, сидирование и инварианты
- [ ] Сравнение прогонов: несколько прогонов рядом, графики
