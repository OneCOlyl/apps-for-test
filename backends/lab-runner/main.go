// lab-runner — HTTP API для пульта полигона (frontends/console).
//
// Запускает k6-сценарии как подпроцесс (образ содержит бинарь k6), стримит лог по SSE,
// хранит историю прогонов с итоговыми метриками, умеет засевать БД и проверять инварианты.
//
//	GET  /scenarios              — список сценариев и их параметров
//	GET  /impls                  — какие реализации сейчас живы
//	GET  /runs                   — история прогонов (новые сверху)
//	POST /runs                   — запустить {scenario, impl, via, params}
//	GET  /runs/{id}              — один прогон
//	GET  /runs/{id}/logs         — лог (Server-Sent Events: сначала накопленное, потом live)
//	POST /runs/{id}/stop         — остановить (SIGINT → k6 печатает итог)
//	POST /seed                   — {impl, n}: TRUNCATE + n счетов
//	GET  /stats?impl=go          — инварианты из БД
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	impls     = []string{"go", "node", "java", "rust"}
	paramRe   = regexp.MustCompile(`^[0-9a-z.]{1,16}$`)
	scenarios = []Scenario{
		{"smoke", "Проверка контракта: коды ответов, идемпотентность, сохранение денег", nil},
		{"load", "Стабильный RPS (open model)", []Param{
			{"RATE", "1000", "запросов/с"}, {"DURATION", "1m", "длительность"}, {"READ_RATIO", "0.8", "доля чтений"}}},
		{"stress", "Ступенчатый рост RPS до MAX_RATE — поиск точки насыщения", []Param{
			{"MAX_RATE", "20000", "пиковый RPS"}, {"STEP", "30s", "длительность ступени"}, {"READ_RATIO", "0.8", "доля чтений"}}},
		{"spike", "Всплеск x10 и восстановление", []Param{{"RATE", "500", "базовый RPS"}}},
		{"race", "Гонки на горячих счетах: без минусов, без deadlock", []Param{
			{"HOT", "10", "число горячих счетов"}, {"VUS", "200", "параллельных клиентов"}, {"DURATION", "30s", "длительность"}}},
		{"idempotency", "Один ключ параллельно DUP раз → ровно один перевод", []Param{
			{"DUP", "20", "дублей на ключ"}, {"KEYS", "200", "число ключей"}}},
	}
)

type Param struct {
	Name, Default, Help string
}

func (p Param) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]string{"name": p.Name, "default": p.Default, "help": p.Help})
}

type Scenario struct {
	Name, Description string
	Params            []Param
}

func (s Scenario) MarshalJSON() ([]byte, error) {
	params := s.Params
	if params == nil {
		params = []Param{}
	}
	return json.Marshal(map[string]any{"name": s.Name, "description": s.Description, "params": params})
}

// Summary — выжимка из k6 --summary-export.
type Summary struct {
	Requests     float64            `json:"requests"`
	RPS          float64            `json:"rps"`
	FailedRate   float64            `json:"failed_rate"`
	ChecksPassed float64            `json:"checks_passed"`
	ChecksFailed float64            `json:"checks_failed"`
	P50ms        float64            `json:"p50_ms"`
	P95ms        float64            `json:"p95_ms"`
	P99ms        float64            `json:"p99_ms"`
	MaxMs        float64            `json:"max_ms"`
	ByName       map[string]float64 `json:"p99_by_name_ms,omitempty"`
}

type Run struct {
	ID         string            `json:"id"`
	Scenario   string            `json:"scenario"`
	Impl       string            `json:"impl"`
	Via        string            `json:"via"`
	Params     map[string]string `json:"params"`
	Status     string            `json:"status"` // running | passed | failed | stopped
	ExitCode   int               `json:"exit_code"`
	StartedAt  time.Time         `json:"started_at"`
	FinishedAt *time.Time        `json:"finished_at,omitempty"`
	Summary    *Summary          `json:"summary,omitempty"`

	cmd   *exec.Cmd
	lines []string
	subs  map[chan string]struct{}
}

type runner struct {
	mu      sync.Mutex
	runs    []*Run
	current *Run
	dataDir string
}

func main() {
	r := &runner{dataDir: getenv("DATA_DIR", "/data")}
	os.MkdirAll(filepath.Join(r.dataDir, "runs"), 0o755)
	r.load()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("GET /scenarios", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, scenarios) })
	mux.HandleFunc("GET /impls", r.impls)
	mux.HandleFunc("GET /runs", r.list)
	mux.HandleFunc("POST /runs", r.start)
	mux.HandleFunc("GET /runs/{id}", r.get)
	mux.HandleFunc("GET /runs/{id}/logs", r.logs)
	mux.HandleFunc("POST /runs/{id}/stop", r.stop)
	mux.HandleFunc("POST /seed", r.seed)
	mux.HandleFunc("GET /stats", r.stats)

	addr := ":" + getenv("PORT", "8080")
	log.Printf("lab-runner listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

// ---------- runs ----------

type startReq struct {
	Scenario string            `json:"scenario"`
	Impl     string            `json:"impl"`
	Via      string            `json:"via"`
	Params   map[string]string `json:"params"`
}

func (r *runner) start(w http.ResponseWriter, req *http.Request) {
	var body startReq
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		writeErr(w, 400, "bad json")
		return
	}
	idx := slices.IndexFunc(scenarios, func(s Scenario) bool { return s.Name == body.Scenario })
	if idx < 0 || !slices.Contains(impls, body.Impl) {
		writeErr(w, 400, "unknown scenario or impl")
		return
	}
	if body.Via == "" {
		body.Via = "direct"
	}
	if body.Via != "direct" && body.Via != "gateway" {
		writeErr(w, 400, "via must be direct|gateway")
		return
	}
	// Только объявленные параметры и только безопасные значения (без shell, но всё равно строго).
	params := map[string]string{}
	for _, p := range scenarios[idx].Params {
		v, ok := body.Params[p.Name]
		if !ok || v == "" {
			v = p.Default
		}
		if !paramRe.MatchString(v) {
			writeErr(w, 400, "bad value for "+p.Name)
			return
		}
		params[p.Name] = v
	}

	r.mu.Lock()
	if r.current != nil {
		r.mu.Unlock()
		writeErr(w, 409, "another run is in progress: "+r.current.ID)
		return
	}
	run := &Run{
		ID:        fmt.Sprintf("%s-%d", time.Now().UTC().Format("20060102-150405"), len(r.runs)+1),
		Scenario:  body.Scenario,
		Impl:      body.Impl,
		Via:       body.Via,
		Params:    params,
		Status:    "running",
		StartedAt: time.Now().UTC(),
		subs:      map[chan string]struct{}{},
	}
	r.current = run
	r.runs = append(r.runs, run)
	r.mu.Unlock()

	if err := r.launch(run); err != nil {
		r.finish(run, -1, "failed")
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 201, r.snapshot(run))
}

func (r *runner) launch(run *Run) error {
	base := "http://payments-" + run.Impl + ":8080"
	if run.Via == "gateway" {
		base = "http://gateway:8080/" + run.Impl
	}
	accounts := r.maxAccountID(run.Impl)
	args := []string{"run", "--no-color",
		"-o", "experimental-prometheus-rw",
		"--tag", "impl=" + run.Impl,
		"--summary-trend-stats", "avg,med,p(95),p(99),max",
		"--summary-export", r.summaryPath(run.ID),
		"-e", "BASE_URL=" + base,
		"-e", "ACCOUNTS=" + strconv.FormatInt(max(accounts, 2), 10),
		"-e", "RUN_ID=" + run.ID,
	}
	for k, v := range run.Params {
		args = append(args, "-e", k+"="+v)
	}
	args = append(args, filepath.Join(getenv("SCRIPTS_DIR", "/scripts"), run.Scenario+".js"))

	cmd := exec.Command("k6", args...)
	pr, pw := io.Pipe()
	cmd.Stdout, cmd.Stderr = pw, pw
	if err := cmd.Start(); err != nil {
		return err
	}
	run.cmd = cmd
	r.emit(run, fmt.Sprintf("$ k6 %s  (ACCOUNTS=%d)", run.Scenario, accounts))

	go func() {
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			r.emit(run, sc.Text())
		}
	}()
	go func() {
		err := cmd.Wait()
		pw.Close()
		code := cmd.ProcessState.ExitCode()
		r.mu.Lock()
		stopping := run.Status == "stopping"
		r.mu.Unlock()
		status := "passed"
		switch {
		case stopping:
			status = "stopped"
		case err != nil: // k6 возвращает 99, если не прошли thresholds
			status = "failed"
		}
		r.finish(run, code, status)
	}()
	return nil
}

func (r *runner) emit(run *Run, line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	run.lines = append(run.lines, line)
	if len(run.lines) > 5000 {
		run.lines = run.lines[len(run.lines)-5000:]
	}
	for ch := range run.subs {
		select {
		case ch <- line:
		default: // медленный подписчик — пропускает строки, а не тормозит k6
		}
	}
}

func (r *runner) finish(run *Run, code int, status string) {
	sum := parseSummary(r.summaryPath(run.ID))
	r.mu.Lock()
	now := time.Now().UTC()
	run.Status, run.ExitCode, run.FinishedAt, run.Summary = status, code, &now, sum
	for ch := range run.subs {
		close(ch)
	}
	run.subs = map[chan string]struct{}{}
	if r.current == run {
		r.current = nil
	}
	r.mu.Unlock()
	r.save()
}

func (r *runner) stop(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	run := r.current
	if run == nil || run.ID != req.PathValue("id") {
		r.mu.Unlock()
		writeErr(w, 404, "run is not active")
		return
	}
	run.Status = "stopping"
	r.mu.Unlock()
	run.cmd.Process.Signal(syscall.SIGINT)
	writeJSON(w, 202, map[string]string{"status": "stopping"})
}

func (r *runner) list(w http.ResponseWriter, _ *http.Request) {
	r.mu.Lock()
	out := make([]Run, 0, len(r.runs))
	for i := len(r.runs) - 1; i >= 0; i-- {
		out = append(out, r.copyLocked(r.runs[i]))
	}
	r.mu.Unlock()
	writeJSON(w, 200, out)
}

func (r *runner) get(w http.ResponseWriter, req *http.Request) {
	run := r.find(req.PathValue("id"))
	if run == nil {
		writeErr(w, 404, "not found")
		return
	}
	writeJSON(w, 200, r.snapshot(run))
}

// logs — Server-Sent Events. Сначала накопленные строки, затем live до конца прогона.
func (r *runner) logs(w http.ResponseWriter, req *http.Request) {
	run := r.find(req.PathValue("id"))
	if run == nil {
		writeErr(w, 404, "not found")
		return
	}
	flusher, _ := w.(http.Flusher)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no") // nginx не должен буферизовать SSE

	r.mu.Lock()
	backlog := slices.Clone(run.lines)
	var ch chan string
	if run.Status == "running" || run.Status == "stopping" {
		ch = make(chan string, 256)
		run.subs[ch] = struct{}{}
	}
	r.mu.Unlock()

	send := func(line string) {
		fmt.Fprintf(w, "data: %s\n\n", line)
	}
	for _, l := range backlog {
		send(l)
	}
	if flusher != nil {
		flusher.Flush()
	}
	if ch != nil {
		defer func() {
			r.mu.Lock()
			delete(run.subs, ch)
			r.mu.Unlock()
		}()
	loop:
		for {
			select {
			case <-req.Context().Done():
				return
			case l, ok := <-ch:
				if !ok {
					break loop
				}
				send(l)
				if flusher != nil {
					flusher.Flush()
				}
			}
		}
	}
	fmt.Fprint(w, "event: end\ndata: end\n\n")
	if flusher != nil {
		flusher.Flush()
	}
}

func (r *runner) find(id string) *Run {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, run := range r.runs {
		if run.ID == id {
			return run
		}
	}
	return nil
}

func (r *runner) snapshot(run *Run) Run {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.copyLocked(run)
}

func (r *runner) copyLocked(run *Run) Run {
	return Run{ID: run.ID, Scenario: run.Scenario, Impl: run.Impl, Via: run.Via, Params: run.Params,
		Status: run.Status, ExitCode: run.ExitCode, StartedAt: run.StartedAt, FinishedAt: run.FinishedAt, Summary: run.Summary}
}

func (r *runner) summaryPath(id string) string {
	return filepath.Join(r.dataDir, "runs", id+".json")
}

func (r *runner) save() {
	r.mu.Lock()
	out := make([]Run, 0, len(r.runs))
	for _, run := range r.runs {
		out = append(out, r.copyLocked(run))
	}
	r.mu.Unlock()
	b, _ := json.MarshalIndent(out, "", "  ")
	os.WriteFile(filepath.Join(r.dataDir, "history.json"), b, 0o644)
}

func (r *runner) load() {
	b, err := os.ReadFile(filepath.Join(r.dataDir, "history.json"))
	if err != nil {
		return
	}
	var saved []Run
	if json.Unmarshal(b, &saved) != nil {
		return
	}
	for i := range saved {
		run := saved[i]
		if run.Status == "running" || run.Status == "stopping" {
			run.Status = "failed" // runner перезапустился посреди прогона
		}
		run.subs = map[chan string]struct{}{}
		r.runs = append(r.runs, &run)
	}
}

// parseSummary читает k6 --summary-export (legacy-формат: metrics.<name>.{rate,count,value,p(99),...}).
func parseSummary(path string) *Summary {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var raw struct {
		Metrics map[string]map[string]any `json:"metrics"`
	}
	if json.Unmarshal(b, &raw) != nil {
		return nil
	}
	num := func(metric, field string) float64 {
		if m, ok := raw.Metrics[metric]; ok {
			if v, ok := m[field].(float64); ok {
				return v
			}
		}
		return 0
	}
	s := &Summary{
		Requests:     num("http_reqs", "count"),
		RPS:          num("http_reqs", "rate"),
		FailedRate:   num("http_req_failed", "value"),
		ChecksPassed: num("checks", "passes"),
		ChecksFailed: num("checks", "fails"),
		P50ms:        num("http_req_duration", "med"),
		P95ms:        num("http_req_duration", "p(95)"),
		P99ms:        num("http_req_duration", "p(99)"),
		MaxMs:        num("http_req_duration", "max"),
		ByName:       map[string]float64{},
	}
	// Подметрики вида http_req_duration{name:POST /transfers} появляются, если на них есть thresholds.
	nameRe := regexp.MustCompile(`^http_req_duration\{name:(.+)\}$`)
	for k, m := range raw.Metrics {
		if mm := nameRe.FindStringSubmatch(k); mm != nil {
			if v, ok := m["p(99)"].(float64); ok {
				s.ByName[mm[1]] = v
			}
		}
	}
	return s
}

// ---------- impls / DB ----------

func (r *runner) impls(w http.ResponseWriter, req *http.Request) {
	type st struct {
		Impl     string `json:"impl"`
		Up       bool   `json:"up"`
		Accounts int64  `json:"accounts"`
	}
	out := make([]st, len(impls))
	var wg sync.WaitGroup
	client := &http.Client{Timeout: 700 * time.Millisecond}
	for i, impl := range impls {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out[i] = st{Impl: impl, Accounts: r.maxAccountID(impl)}
			resp, err := client.Get("http://payments-" + impl + ":8080/health")
			if err == nil {
				out[i].Up = resp.StatusCode == 200
				resp.Body.Close()
			}
		}()
	}
	wg.Wait()
	writeJSON(w, 200, out)
}

func dbConn(ctx context.Context, impl string) (*pgx.Conn, error) {
	return pgx.Connect(ctx, fmt.Sprintf(getenv("DATABASE_URL_TEMPLATE", "postgres://lab:lab@postgres:5432/payments_%s"), impl))
}

func (r *runner) maxAccountID(impl string) int64 {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	c, err := dbConn(ctx, impl)
	if err != nil {
		return 0
	}
	defer c.Close(ctx)
	var n int64
	c.QueryRow(ctx, "SELECT coalesce(max(id), 0) FROM accounts").Scan(&n)
	return n
}

func (r *runner) seed(w http.ResponseWriter, req *http.Request) {
	var body struct {
		Impl string `json:"impl"`
		N    int64  `json:"n"`
	}
	if json.NewDecoder(req.Body).Decode(&body) != nil || !slices.Contains(impls, body.Impl) || body.N < 1 || body.N > 10_000_000 {
		writeErr(w, 400, "need {impl: go|node|java|rust, n: 1..10000000}")
		return
	}
	r.mu.Lock()
	busy := r.current != nil
	r.mu.Unlock()
	if busy {
		writeErr(w, 409, "a load test is running")
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), 5*time.Minute)
	defer cancel()
	c, err := dbConn(ctx, body.Impl)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	defer c.Close(ctx)
	start := time.Now()
	for _, q := range []string{
		"TRUNCATE accounts, transfers RESTART IDENTITY",
		fmt.Sprintf("INSERT INTO accounts(balance) SELECT 1000000 FROM generate_series(1, %d)", body.N),
		"VACUUM ANALYZE accounts",
	} {
		if _, err := c.Exec(ctx, q); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
	}
	writeJSON(w, 200, map[string]any{"impl": body.Impl, "accounts": body.N, "took_ms": time.Since(start).Milliseconds()})
}

func (r *runner) stats(w http.ResponseWriter, req *http.Request) {
	impl := req.URL.Query().Get("impl")
	if !slices.Contains(impls, impl) {
		writeErr(w, 400, "impl must be go|node|java|rust")
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), 30*time.Second)
	defer cancel()
	c, err := dbConn(ctx, impl)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	defer c.Close(ctx)
	var accounts, total, negative, transfers int64
	err = c.QueryRow(ctx, `SELECT count(*), coalesce(sum(balance),0)::bigint, count(*) FILTER (WHERE balance < 0),
		(SELECT count(*) FROM transfers) FROM accounts`).Scan(&accounts, &total, &negative, &transfers)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]int64{"accounts": accounts, "total_balance": total, "negative": negative, "transfers": transfers})
}

// ---------- helpers ----------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
