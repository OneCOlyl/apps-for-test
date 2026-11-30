#!/usr/bin/env python3
"""Генерирует infra/grafana/dashboards/lab.json. Правь тут, а не JSON руками."""
import json
import pathlib

DS = {"type": "prometheus", "uid": "prom"}
L = '{lang=~"$lang"}'
R = "[$__rate_interval]"
panels: list = []
y = 0


def row(title):
    global y
    panels.append({"type": "row", "title": title, "gridPos": {"h": 1, "w": 24, "x": 0, "y": y}, "collapsed": False})
    y += 1


def ts(title, exprs, unit="short", w=8, desc=""):
    x = sum(p["gridPos"]["w"] for p in panels if p["gridPos"]["y"] == y and p["type"] != "row")
    panels.append({
        "type": "timeseries", "title": title, "description": desc, "datasource": DS,
        "gridPos": {"h": 8, "w": w, "x": x, "y": y},
        "fieldConfig": {"defaults": {"unit": unit, "custom": {"lineWidth": 2, "fillOpacity": 5}}, "overrides": []},
        "options": {"legend": {"displayMode": "table", "placement": "bottom", "calcs": ["mean", "max", "lastNotNull"]},
                    "tooltip": {"mode": "multi", "sort": "desc"}},
        "targets": [{"datasource": DS, "expr": e, "legendFormat": lf, "refId": chr(65 + i)}
                    for i, (e, lf) in enumerate(exprs)],
    })


def nextline():
    global y
    y += 8


row("Сервис (метрики приложения)")
ts("RPS по языкам", [(f"sum by (lang) (rate(http_requests_total{L}{R}))", "{{lang}}")], "reqps")
ts("Latency p99 по маршрутам",
   [(f"histogram_quantile(0.99, sum by (le, lang, method, route) (rate(http_request_duration_seconds_bucket{L}{R})))", "{{lang}} {{method}} {{route}}")],
   "s", desc="99% запросов быстрее этого значения. Растёт первым при насыщении.")
ts("Latency p50 по маршрутам",
   [(f"histogram_quantile(0.5, sum by (le, lang, method, route) (rate(http_request_duration_seconds_bucket{L}{R})))", "{{lang}} {{method}} {{route}}")], "s")
nextline()
ts("Ответы по статусам", [(f"sum by (lang, status) (rate(http_requests_total{L}{R}))", "{{lang}} {{status}}")], "reqps",
   desc="422 = insufficient_funds (норма), 5xx = проблема")
ts("DB pool: занято соединений", [(f"sum by (lang) (db_pool_in_use{L})", "{{lang}}")],
   desc="Упирается в DB_POOL_SIZE — запросы ждут соединение (см. теорию: пулы и закон Литтла)")
ts("Реплики сервиса (up)", [('sum by (lang) (up{job="payments",lang=~"$lang"})', "{{lang}}")])
nextline()

row("Ресурсы контейнеров (cAdvisor)")
C = '{name=~"hl-lab-(payments|postgres|gateway).*"}'
ts("CPU (ядер)", [(f"sum by (name) (rate(container_cpu_usage_seconds_total{C}{R}))", "{{name}}")], w=12)
ts("Память (working set)", [(f"sum by (name) (container_memory_working_set_bytes{C})", "{{name}}")], "bytes", 12)
nextline()
ts("Эффективность: RPS на 1 ядро CPU",
   [(f'sum by (lang) (rate(http_requests_total{L}{R})) / on (lang) sum by (lang) (label_replace('
     f'rate(container_cpu_usage_seconds_total{{name=~"hl-lab-payments-.*"}}{R}), "lang", "$1", "name", "hl-lab-payments-([a-z]+)-.*"))',
     "{{lang}}")],
   w=12, desc="Главная метрика для сравнения языков: сколько запросов даёт одно ядро.")
ts("Throttling CPU (упор в лимит cpus)",
   [(f"sum by (name) (rate(container_cpu_cfs_throttled_periods_total{C}{R}))", "{{name}}")], w=12)
nextline()

row("PostgreSQL")
D = '{datname=~"payments_.*"}'
ts("Транзакции/с (commit)", [(f"sum by (datname) (rate(pg_stat_database_xact_commit{D}{R}))", "{{datname}}")])
ts("Rollback/с", [(f"sum by (datname) (rate(pg_stat_database_xact_rollback{D}{R}))", "{{datname}}")],
   desc="Откаты: insufficient_funds, ошибки. Растут в race-тесте.")
ts("Deadlocks", [(f"sum by (datname) (increase(pg_stat_database_deadlocks{D}{R}))", "{{datname}}")],
   desc="Должно быть 0 благодаря упорядоченным блокировкам. Убери сортировку id в коде — увидишь рост.")
nextline()
ts("Соединения к БД", [(f"sum by (datname) (pg_stat_database_numbackends{D})", "{{datname}}")])
ts("Cache hit ratio",
   [(f"sum by (datname) (rate(pg_stat_database_blks_hit{D}{R})) / (sum by (datname) (rate(pg_stat_database_blks_hit{D}{R}))"
     f" + sum by (datname) (rate(pg_stat_database_blks_read{D}{R})))", "{{datname}}")], "percentunit")
ts("Блокировки по типам", [('sum by (mode) (pg_locks_count{datname=~"payments_.*"})', "{{mode}}")])
nextline()

row("k6 (генератор нагрузки)")
ts("k6: отправлено RPS", [(f"sum by (impl) (rate(k6_http_reqs_total{R}))", "{{impl}}")], "reqps")
ts("k6: p99 со стороны клиента", [("max by (impl, name) (k6_http_req_duration_p99)", "{{impl}} {{name}}")], "ms",
   desc="Latency, которую видит клиент (включая сеть и очереди)")
ts("k6: активные VU", [("sum by (impl) (k6_vus)", "{{impl}}")],
   desc="При open-model рост VU = сервис не успевает, запросы копятся")
nextline()

dash = {
    "uid": "hl-lab", "title": "High-Load Lab", "schemaVersion": 39, "version": 1,
    "refresh": "5s", "time": {"from": "now-15m", "to": "now"}, "tags": ["lab"],
    "templating": {"list": [{
        "name": "lang", "label": "Язык", "type": "query", "datasource": DS,
        "query": {"query": 'label_values(up{job="payments"}, lang)', "refId": "Q"},
        "includeAll": True, "multi": True, "current": {"text": "All", "value": "$__all"}, "refresh": 2,
    }]},
    "panels": panels,
}
out = pathlib.Path(__file__).resolve().parent.parent / "infra/grafana/dashboards/lab.json"
out.write_text(json.dumps(dash, ensure_ascii=False, indent=2))
print(f"written {out} ({len(panels)} panels)")
