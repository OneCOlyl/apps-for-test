# 07. Лимиты ОС: файловые дескрипторы, backlog, порты

> У Rust лучший p99 — 0,7 мс. И при этом 1,5% запросов падают по таймауту, а ещё 1019 висят вечно. Сервис ни при чём: его остановила цифра 1024 из ядра Linux.

<figure>
  <img src="diagrams/07-fd-limit.svg" alt="Бюджет 1024 файловых дескриптора: служебные и соединения к базе занимают несколько, остальное — сокеты клиентов. На 1019-м сокете accept получает EMFILE.">
  <figcaption>У процесса есть бюджет дескрипторов. Каждое новое соединение берёт один. Когда бюджет кончился, новые соединения просто не создаются.</figcaption>
</figure>

**Если коротко**

- Каждое TCP-соединение занимает файловый дескриптор. Их число ограничено.
- Docker по умолчанию даёт soft-лимит 1024. Go, Node и Java поднимают его сами, Rust — нет.
- Лимит должен задавать тот, кто запускает контейнер: `ulimits.nofile` в compose.

## Аналогия

Гардероб с 1024 номерками. Пальто принимают, пока есть свободные номерки. Все разобрали — новое пальто повесить некуда, и человек уходит ни с чем.

Соединения — это пальто. Номерки — дескрипторы. Когда они кончились, сервер не может принять новый запрос, даже если процессор свободен.

## История бага

При `make load IMPL=rust RATE=3000` у Rust был лучший p99 (0,7 мс), но:

- около 1,5% запросов падали с `dial: i/o timeout`;
- примерно 1019 запросов не получали ответа никогда;
- у Go, Node и Java при той же нагрузке всё было чисто.

Шаг за шагом:

1. `dial: i/o timeout` значит, что соединение не устанавливается. До кода сервиса запрос не доходит.
2. `ss -tn` внутри контейнера показал всего два установленных соединения, хотя k6 ждал 1019.
3. Число 1019 повторялось из прогона в прогон — подозрительно близко к 1024.
4. `/proc/<pid>/limits` показал разницу: у Go, Node и Java soft-лимит уже поднят до 524288, у Rust — 1024.

Осталось сложить: 1024 минус стандартные потоки, epoll и соединения к базе — как раз около 1019 сокетов.

## Как это работает

### Что такое файловый дескриптор

Сокет, файл, pipe, соединение с базой — всё это дескрипторы, номера в таблице ресурсов процесса. Один TCP-коннект — один номер.

Когда номера кончаются, `accept()` возвращает ошибку `EMFILE: too many open files`. Новые соединения остаются в очереди ядра или отбрасываются — снаружи это выглядит как таймаут.

### Soft и hard

У лимита две границы: soft — текущая, hard — максимальная. Процесс может поднять soft до hard сам.

- Go с версии 1.19 поднимает при старте.
- Node (libuv) и JVM (`-XX:+MaxFDLimit`) тоже.
- Rust не поднимает — остаётся на 1024.

Фикс — задать лимит в инфраструктуре, а не надеяться на рантайм:

```yaml
ulimits:
  nofile: { soft: 65535, hard: 65535 }
```

### Что ещё ограничивает ОС

| Лимит | Где | Симптом |
|---|---|---|
| `RLIMIT_NOFILE` | `ulimit -n`, `ulimits` в compose | `EMFILE`, висящие соединения |
| accept backlog | `listen(fd, N)`, `net.core.somaxconn` | новые соединения отбрасываются при всплеске |
| эфемерные порты | `net.ipv4.ip_local_port_range` (~28 тыс.) | `EADDRNOTAVAIL` у клиента |
| TIME_WAIT | закрытые соединения живут 60 с | порты кончаются без keep-alive |
| conntrack | `nf_conntrack_max` | случайные потери пакетов на высоком RPS |

Поэтому keep-alive и пулы нужны не только ради скорости. Клиент, который открывает новое соединение на каждый запрос при 10 000 RPS, исчерпает 28 тысяч портов примерно за три секунды — и будет ждать TIME_WAIT.

## Проверь на полигоне

```bash
# воспроизвести баг: убери блок ulimits в compose.yaml
make up IMPL=rust
make load IMPL=rust RATE=3000 DURATION=20s
```

Смотри итог k6: строки `interrupted iterations` и `http_req_failed`.

```bash
# лимиты процесса
docker run --rm --pid container:hl-lab-payments-rust-1 nicolaka/netshoot \
  sh -c 'grep "open files" /proc/$(pgrep payments)/limits'

# сокеты внутри контейнера во время нагрузки
docker run --rm --network container:hl-lab-payments-rust-1 nicolaka/netshoot \
  ss -s
```

Верни `ulimits` и проверь, что `interrupted iterations` равно нулю.

## Проверь себя

- Почему баг не проявлялся в smoke-тесте и на низком RPS?
- Сколько соединений откроет k6 при 3000 RPS и latency 300 мкс? А при 1 с?
- Что случится с клиентом, который открывает новое соединение на каждый запрос при 10 000 RPS?

## Источники

- [Go 1.19 release notes (open file limit raised at startup)](https://go.dev/doc/go1.19)
- [setrlimit(2) — Linux man page](https://man7.org/linux/man-pages/man2/setrlimit.2.html)
- [Define services (ulimits) — Docker Compose docs](https://docs.docker.com/reference/compose-file/services/)
- [tcp(7) — Linux man page (TIME_WAIT, backlog)](https://man7.org/linux/man-pages/man7/tcp.7.html)
- [ip-sysctl (somaxconn, ip_local_port_range) — Linux kernel docs](https://www.kernel.org/doc/Documentation/networking/ip-sysctl.txt)
