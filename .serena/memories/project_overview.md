# High-Load Lab (apps-for-test)

Polyglot benchmark playground: one payments service implemented four times against one OpenAPI contract (contracts/payments.openapi.yaml).

- backends/payments-go     net/http + pgx, goroutine per request
- backends/payments-node   Fastify + pg + node:cluster
- backends/payments-java   Spring Boot 3.5, JDBC/Hikari, virtual threads
- backends/payments-rust   axum + sqlx + tokio
- backends/lab-runner, lab-feed   Go load harness
- frontends/*             TS lab UIs sharing frontends/core (vanilla, react, vue, svelte, solid, angular) + console
- infra/                  Prometheus, Grafana, nginx gateway, k6

Everything runs in Docker; no local Go/Node/Java/Rust toolchain needed. Entry point is the Makefile: make up IMPL=go|node|java|rust|all, make seed, make smoke, make load, make stress, make spike, make race, make idempotency, make bench, make scale, make stats.

Domain invariants: money is conserved; transfers are idempotent by key; hot-row races must not produce negative balances or deadlocks.

Serena languages enabled: go, java, typescript (rust omitted: no rust-analyzer/rustup on this workstation).