-- Схема платёжного домена (одинаковая для всех языков).
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

CREATE TABLE accounts (
    id      BIGSERIAL PRIMARY KEY,
    balance BIGINT NOT NULL CHECK (balance >= 0)
);

-- FK на accounts намеренно нет: проверка FK берёт KEY SHARE lock на строки счетов
-- и добавляет работы на горячем пути. Существование счёта проверяется
-- через rowcount в UPDATE (см. docs/theory/03-concurrency-locks.md).
CREATE TABLE transfers (
    id              BIGSERIAL PRIMARY KEY,
    idempotency_key TEXT        NOT NULL UNIQUE,
    from_id         BIGINT      NOT NULL,
    to_id           BIGINT      NOT NULL,
    amount          BIGINT      NOT NULL CHECK (amount > 0),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
