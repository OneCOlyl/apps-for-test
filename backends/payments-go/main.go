// payments-go — реализация Payments Lab API на Go.
// net/http (goroutine на запрос) + pgxpool + Prometheus.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Общие для всех языков бакеты латентности (секунды).
var buckets = []float64{0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5}

var (
	reqTotal = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "http_requests_total", Help: "HTTP requests",
	}, []string{"method", "route", "status"})
	reqDuration = prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name: "http_request_duration_seconds", Help: "HTTP latency", Buckets: buckets,
	}, []string{"method", "route"})
	poolInUse = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "db_pool_in_use", Help: "DB connections checked out",
	})
)

var errInsufficient = errors.New("insufficient_funds")
var errNotFound = errors.New("not_found")

type server struct{ db *pgxpool.Pool }

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	poolSize, _ := strconv.Atoi(getenv("DB_POOL_SIZE", "32"))
	cfg.MaxConns = int32(poolSize)
	cfg.MinConns = int32(poolSize)

	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	reg := prometheus.NewRegistry()
	reg.MustRegister(reqTotal, reqDuration, poolInUse,
		collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	go func() {
		for range time.Tick(time.Second) {
			poolInUse.Set(float64(db.Stat().AcquiredConns()))
		}
	}()

	s := &server{db: db}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.Handle("GET /metrics", promhttp.HandlerFor(reg, promhttp.HandlerOpts{}))
	mux.HandleFunc("GET /accounts", instrument("/accounts", s.listAccounts))
	mux.HandleFunc("POST /accounts", instrument("/accounts", s.createAccount))
	mux.HandleFunc("GET /accounts/{id}", instrument("/accounts/{id}", s.getAccount))
	mux.HandleFunc("GET /transfers", instrument("/transfers", s.listTransfers))
	mux.HandleFunc("POST /transfers", instrument("/transfers", s.transfer))
	mux.HandleFunc("GET /stats", instrument("/stats", s.stats))

	srv := &http.Server{Addr: ":" + getenv("PORT", "8080"), Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(shutdownCtx)
	}()
	log.Printf("payments-go listening on %s (pool=%d)", srv.Addr, poolSize)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// ---------- handlers ----------

func (s *server) createAccount(w http.ResponseWriter, r *http.Request) int {
	var body struct {
		Balance *int64 `json:"balance"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || body.Balance == nil || *body.Balance < 0 {
		return writeErr(w, 400, "bad_request")
	}
	var id int64
	err := s.db.QueryRow(r.Context(), `INSERT INTO accounts(balance) VALUES ($1) RETURNING id`, *body.Balance).Scan(&id)
	if err != nil {
		return internal(w, err)
	}
	return writeJSON(w, 201, map[string]int64{"id": id, "balance": *body.Balance})
}

func (s *server) getAccount(w http.ResponseWriter, r *http.Request) int {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return writeErr(w, 400, "bad_request")
	}
	var balance int64
	err = s.db.QueryRow(r.Context(), `SELECT balance FROM accounts WHERE id = $1`, id).Scan(&balance)
	if errors.Is(err, pgx.ErrNoRows) {
		return writeErr(w, 404, "not_found")
	} else if err != nil {
		return internal(w, err)
	}
	return writeJSON(w, 200, map[string]int64{"id": id, "balance": balance})
}

type transferReq struct {
	From   int64 `json:"from"`
	To     int64 `json:"to"`
	Amount int64 `json:"amount"`
}

func (s *server) transfer(w http.ResponseWriter, r *http.Request) int {
	key := r.Header.Get("Idempotency-Key")
	var t transferReq
	if key == "" || len(key) > 64 || json.NewDecoder(r.Body).Decode(&t) != nil ||
		t.Amount <= 0 || t.From <= 0 || t.To <= 0 || t.From == t.To {
		return writeErr(w, 400, "bad_request")
	}

	var id int64
	created := false
	err := pgx.BeginFunc(r.Context(), s.db, func(tx pgx.Tx) error {
		// 1. Идемпотентность: уникальный ключ. Конкурентный дубль подождёт коммита первого.
		err := tx.QueryRow(r.Context(),
			`INSERT INTO transfers(idempotency_key, from_id, to_id, amount) VALUES ($1,$2,$3,$4)
			 ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
			key, t.From, t.To, t.Amount).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return tx.QueryRow(r.Context(),
				`SELECT id, from_id, to_id, amount FROM transfers WHERE idempotency_key = $1`, key).
				Scan(&id, &t.From, &t.To, &t.Amount)
		} else if err != nil {
			return err
		}
		created = true

		// 2. Блокируем строки в порядке возрастания id — иначе A→B и B→A дадут deadlock.
		first, second := t.From, t.To
		if first > second {
			first, second = second, first
		}
		for _, acc := range []int64{first, second} {
			delta := t.Amount
			if acc == t.From {
				delta = -t.Amount
			}
			tag, err := tx.Exec(r.Context(),
				`UPDATE accounts SET balance = balance + $2 WHERE id = $1 AND balance + $2 >= 0`, acc, delta)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				var exists bool
				if err := tx.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM accounts WHERE id=$1)`, acc).Scan(&exists); err != nil {
					return err
				}
				if !exists {
					return errNotFound
				}
				return errInsufficient
			}
		}
		return nil
	})

	switch {
	case errors.Is(err, errNotFound):
		return writeErr(w, 404, "not_found")
	case errors.Is(err, errInsufficient):
		return writeErr(w, 422, "insufficient_funds")
	case err != nil:
		return internal(w, err)
	}
	status := 200
	if created {
		status = 201
	}
	return writeJSON(w, status, map[string]int64{"id": id, "from": t.From, "to": t.To, "amount": t.Amount})
}

func (s *server) stats(w http.ResponseWriter, r *http.Request) int {
	var accounts, total, transfers int64
	err := s.db.QueryRow(r.Context(),
		`SELECT (SELECT count(*) FROM accounts), (SELECT coalesce(sum(balance),0) FROM accounts), (SELECT count(*) FROM transfers)`).
		Scan(&accounts, &total, &transfers)
	if err != nil {
		return internal(w, err)
	}
	return writeJSON(w, 200, map[string]int64{"accounts": accounts, "total_balance": total, "transfers": transfers})
}

// listAccounts — keyset-пагинация: WHERE id > $after ORDER BY id LIMIT $n.
// OFFSET 900000 заставил бы БД прочитать и выбросить 900k строк; keyset идёт сразу по индексу.
func (s *server) listAccounts(w http.ResponseWriter, r *http.Request) int {
	after, ok1 := queryInt(r, "after", 0, 0)
	limit, ok2 := queryInt(r, "limit", 100, 1)
	if !ok1 || !ok2 || limit > 1000 {
		return writeErr(w, 400, "bad_request")
	}
	rows, err := s.db.Query(r.Context(), `SELECT id, balance FROM accounts WHERE id > $1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return internal(w, err)
	}
	defer rows.Close()
	type item struct {
		ID      int64 `json:"id"`
		Balance int64 `json:"balance"`
	}
	items := make([]item, 0, limit)
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.ID, &it.Balance); err != nil {
			return internal(w, err)
		}
		items = append(items, it)
	}
	if rows.Err() != nil {
		return internal(w, rows.Err())
	}
	var next *int64
	if int64(len(items)) == limit {
		next = &items[len(items)-1].ID
	}
	return writeJSON(w, 200, map[string]any{"items": items, "next_after": next})
}

// listTransfers — последние переводы, новые сверху (keyset по id DESC).
func (s *server) listTransfers(w http.ResponseWriter, r *http.Request) int {
	before, ok1 := queryInt(r, "before", math.MaxInt64, 1)
	limit, ok2 := queryInt(r, "limit", 50, 1)
	if !ok1 || !ok2 || limit > 1000 {
		return writeErr(w, 400, "bad_request")
	}
	rows, err := s.db.Query(r.Context(),
		`SELECT id, from_id, to_id, amount, (extract(epoch FROM created_at) * 1000)::bigint
		 FROM transfers WHERE id < $1 ORDER BY id DESC LIMIT $2`, before, limit)
	if err != nil {
		return internal(w, err)
	}
	defer rows.Close()
	type item struct {
		ID        int64 `json:"id"`
		From      int64 `json:"from"`
		To        int64 `json:"to"`
		Amount    int64 `json:"amount"`
		CreatedAt int64 `json:"created_at"`
	}
	items := make([]item, 0, limit)
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.ID, &it.From, &it.To, &it.Amount, &it.CreatedAt); err != nil {
			return internal(w, err)
		}
		items = append(items, it)
	}
	if rows.Err() != nil {
		return internal(w, rows.Err())
	}
	var next *int64
	if int64(len(items)) == limit {
		next = &items[len(items)-1].ID
	}
	return writeJSON(w, 200, map[string]any{"items": items, "next_before": next})
}

// ---------- helpers ----------

// queryInt читает целый query-параметр; отсутствует → def; не число или < min → ok=false.
func queryInt(r *http.Request, name string, def, min int64) (int64, bool) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return def, true
	}
	n, err := strconv.ParseInt(v, 10, 64)
	return n, err == nil && n >= min
}

func instrument(route string, h func(http.ResponseWriter, *http.Request) int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		status := h(w, r)
		reqDuration.WithLabelValues(r.Method, route).Observe(time.Since(start).Seconds())
		reqTotal.WithLabelValues(r.Method, route, strconv.Itoa(status)).Inc()
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) int {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
	return status
}

func writeErr(w http.ResponseWriter, status int, code string) int {
	return writeJSON(w, status, map[string]string{"error": code})
}

func internal(w http.ResponseWriter, err error) int {
	log.Printf("internal error: %v", err)
	return writeErr(w, 500, "internal")
}

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
