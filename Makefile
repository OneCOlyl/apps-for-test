# High-Load Lab — единая точка входа.
# IMPL = go | node | java | rust | all
IMPL     ?= go
N        ?= 100000
REPLICAS ?= 1
# VIA=direct — k6 бьёт прямо в контейнер; VIA=gateway — через nginx (нужно для REPLICAS>1)
VIA      ?= direct

IMPLS     := go node java rust
DC        := docker compose
INFRA     := postgres prometheus grafana postgres-exporter cadvisor gateway
TARGETS   := $(if $(filter all,$(IMPL)),$(IMPLS),$(IMPL))
PROFILES  := $(foreach i,$(TARGETS),--profile $(i))

ifeq ($(VIA),gateway)
BASE_URL = http://gateway:8080/$(IMPL)
else
BASE_URL = http://payments-$(IMPL):8080
endif

K6 = $(DC) run --rm -e BASE_URL=$(BASE_URL) -e ACCOUNTS=$(N) -e RUN_ID=$$(date +%s%N) \
     $(foreach v,RATE DURATION READ_RATIO MAX_RATE STEP MAX_VUS HOT VUS DUP KEYS,$(if $($(v)),-e $(v)=$($(v)))) \
     k6 run -o experimental-prometheus-rw --tag impl=$(IMPL)

.DEFAULT_GOAL := help
.PHONY: help start up infra web down clean build scale seed stats psql logs ps \
        smoke load stress spike race idempotency bench urls

# Всё сразу. --profile all добавляет 4 реализации к сервисам без профиля (БД, gateway, мониторинг,
# фронтенд, lab-feed, lab-runner); k6 (profile tools) не трогаем. --wait — пока Postgres не станет healthy,
# а остальные — running. Сеем только пустые БД: повторный `make start` не стирает данные экспериментов.
start: ## ВСЁ одной командой: БД, 4 сервиса, gateway, мониторинг, веб; пустые БД засеиваются (N=100000)
	$(DC) --profile all up -d --build --wait --wait-timeout 300
	@for i in $(IMPLS); do \
	  n=$$($(DC) exec -T postgres psql -U lab -d payments_$$i -tAc "SELECT count(*) FROM accounts"); \
	  if [ "$$n" = 0 ]; then $(MAKE) --no-print-directory seed IMPL=$$i N=$(N); \
	  else echo "payments_$$i: $$n счетов — seed пропущен (заново: make seed IMPL=$$i)"; fi; \
	done
	@# JVM стартует секунды: ждём /health каждой реализации изнутри сети (на хосте нужен только docker).
	@for i in $(IMPLS); do \
	  ok=; for t in $$(seq 120); do \
	    if $(DC) exec -T gateway wget -qO- http://payments-$$i:8080/health >/dev/null 2>&1; then ok=1; break; fi; sleep 1; \
	  done; \
	  if [ -n "$$ok" ]; then echo "payments-$$i: ok"; else echo "payments-$$i: не отвечает — make logs IMPL=$$i"; exit 1; fi; \
	done
	@$(MAKE) --no-print-directory urls

help: ## Список команд
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

infra: ## Поднять только инфраструктуру (Postgres, Prometheus, Grafana, ...)
	$(DC) up -d $(INFRA)

up: infra ## Поднять сервис(ы): make up IMPL=go|node|java|rust|all
	$(DC) $(PROFILES) up -d --build $(foreach i,$(TARGETS),payments-$(i))
	@$(MAKE) --no-print-directory urls

web: ## Веб-версия: хаб, теория, лаборатории → http://localhost:18090
	$(DC) up -d --build frontend
	@$(MAKE) --no-print-directory urls

build: ## Пересобрать образ(ы) сервиса
	$(DC) $(PROFILES) build $(foreach i,$(TARGETS),payments-$(i))

scale: ## Горизонтальное масштабирование: make scale IMPL=go REPLICAS=4
	$(DC) --profile $(IMPL) up -d --no-recreate --scale payments-$(IMPL)=$(REPLICAS) payments-$(IMPL)

down: ## Остановить всё (данные сохраняются)
	$(DC) --profile all --profile tools down

clean: ## Остановить и удалить ВСЕ данные (volumes)
	$(DC) --profile all --profile tools down -v

seed: ## Засеять N счетов (по 1 000 000 коп.): make seed IMPL=go N=1000000
	@for i in $(TARGETS); do \
	  echo "seeding payments_$$i with $(N) accounts..."; \
	  $(DC) exec -T postgres psql -q -U lab -d payments_$$i -c "\timing on" \
	    -c "TRUNCATE accounts, transfers RESTART IDENTITY" \
	    -c "INSERT INTO accounts(balance) SELECT 1000000 FROM generate_series(1, $(N))" \
	    -c "VACUUM ANALYZE accounts"; \
	done

stats: ## Инварианты: число счетов, сумма денег, число переводов
	@for i in $(TARGETS); do \
	  printf "%-5s " $$i; $(DC) exec -T postgres psql -U lab -d payments_$$i -tA -F' | ' -c \
	    "SELECT 'accounts=' || count(*), 'total=' || sum(balance), 'negative=' || count(*) FILTER (WHERE balance < 0), \
	            'transfers=' || (SELECT count(*) FROM transfers) FROM accounts"; \
	done

psql: ## Консоль Postgres в БД сервиса
	$(DC) exec postgres psql -U lab -d payments_$(IMPL)

logs: ## Логи сервиса
	$(DC) --profile $(IMPL) logs -f --tail=100 payments-$(IMPL)

ps: ## Статус контейнеров
	$(DC) --profile all ps

# ---------- нагрузка (параметры: RATE DURATION READ_RATIO MAX_RATE STEP MAX_VUS HOT VUS DUP KEYS) ----------
smoke: ## Проверка контракта
	$(K6) /scripts/smoke.js
load: ## Стабильный RPS: make load IMPL=go RATE=5000 DURATION=2m
	$(K6) /scripts/load.js
stress: ## Поиск предела: make stress IMPL=rust MAX_RATE=40000
	$(K6) /scripts/stress.js
spike: ## Всплеск x10: make spike IMPL=node RATE=1000
	$(K6) /scripts/spike.js
race: ## Гонки на горячих счетах: make race IMPL=java HOT=2 VUS=300
	$(K6) /scripts/race.js
idempotency: ## Дубли запросов в параллель: make idempotency IMPL=go DUP=50
	$(K6) /scripts/idempotency.js

bench: ## Одинаковый load по всем языкам по очереди: make bench RATE=3000 DURATION=1m
	@for i in $(IMPLS); do $(MAKE) --no-print-directory load IMPL=$$i || true; done

urls:
	@echo ""
	@echo "  Grafana     http://localhost:3000"
	@echo "  Prometheus  http://localhost:9090"
	@echo "  Gateway     http://localhost:$${GATEWAY_PORT:-18088}/{go,node,java,rust}/health"
	@echo "  Web         http://localhost:$${FRONTEND_PORT:-18090}"
