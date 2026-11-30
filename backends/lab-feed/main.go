// lab-feed — генератор realtime-потока переводов для Frontend Lab.
//
//	GET /ws?rate=5000&format=json|binary
//
// Шлёт синтетические события «перевод» с заданной частотой (до 200k/с) пачками каждые 10 мс.
// Если клиент не успевает читать (TCP-буфер полон), сервер НЕ копит очередь, а выбрасывает
// события и сообщает об этом в stats-кадре — это и есть backpressure.
//
// Форматы:
//
//	json   — текстовый кадр: [{"id":1,"from":5,"to":9,"amount":100,"ts":1731744000000.5}, ...]
//	binary — бинарный кадр: N × 24 байта little-endian: u32 id, u32 from, u32 to, u32 amount, f64 ts(ms)
//
// Раз в секунду — текстовый кадр {"type":"stats","sent":N,"dropped":N,"rate":N}.
package main

import (
	"context"
	"encoding/binary"
	"errors"
	"log"
	"math"
	"math/rand/v2"
	"net/http"
	"os"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

const (
	tick       = 10 * time.Millisecond
	maxRate    = 200_000
	accounts   = 1_000_000
	binarySize = 24
)

var (
	sentTotal    = promauto.NewCounterVec(prometheus.CounterOpts{Name: "feed_events_sent_total", Help: "Events sent"}, []string{"format"})
	droppedTotal = promauto.NewCounterVec(prometheus.CounterOpts{Name: "feed_events_dropped_total", Help: "Events dropped due to slow client"}, []string{"format"})
	clients      = promauto.NewGauge(prometheus.GaugeOpts{Name: "feed_clients", Help: "Connected WebSocket clients"})
	seq          atomic.Uint32
)

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	mux.Handle("GET /metrics", promhttp.Handler())
	mux.HandleFunc("GET /ws", serveWS)

	addr := ":" + getenv("PORT", "8080")
	log.Printf("lab-feed listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

func serveWS(w http.ResponseWriter, r *http.Request) {
	rate, err := strconv.Atoi(r.URL.Query().Get("rate"))
	if err != nil || rate < 1 || rate > maxRate {
		http.Error(w, "rate must be 1.."+strconv.Itoa(maxRate), http.StatusBadRequest)
		return
	}
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "json"
	}
	if format != "json" && format != "binary" {
		http.Error(w, "format must be json|binary", http.StatusBadRequest)
		return
	}

	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns:  []string{"*"}, // учебный стенд; в проде — явный список origin
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		return
	}
	defer c.CloseNow()
	clients.Inc()
	defer clients.Dec()

	// Читаем входящие кадры только ради close/ping; данные от клиента не нужны.
	ctx := c.CloseRead(r.Context())
	stream(ctx, c, rate, format)
}

func stream(ctx context.Context, c *websocket.Conn, rate int, format string) {
	ticker := time.NewTicker(tick)
	defer ticker.Stop()
	start := time.Now()
	lastStats := start
	var sent, dropped int64
	// Не больше 1/20 секундного объёма в одном кадре: при отставании не шлём «догоняющий» залп.
	maxPerFrame := max(1, rate/20)
	buf := make([]byte, 0, 64*1024)

	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			due := int64(float64(rate)*now.Sub(start).Seconds()) - sent - dropped
			if due > int64(maxPerFrame) {
				dropped += due - int64(maxPerFrame)
				droppedTotal.WithLabelValues(format).Add(float64(due - int64(maxPerFrame)))
				due = int64(maxPerFrame)
			}
			if due > 0 {
				var typ websocket.MessageType
				buf, typ = encode(buf[:0], int(due), format)
				if err := write(ctx, c, typ, buf); err != nil {
					return
				}
				sent += due
				sentTotal.WithLabelValues(format).Add(float64(due))
			}
			if now.Sub(lastStats) >= time.Second {
				lastStats = now
				stats := []byte(`{"type":"stats","sent":` + strconv.FormatInt(sent, 10) +
					`,"dropped":` + strconv.FormatInt(dropped, 10) + `,"rate":` + strconv.Itoa(rate) + `}`)
				if err := write(ctx, c, websocket.MessageText, stats); err != nil {
					return
				}
			}
		}
	}
}

// write с таймаутом: если клиент не читает, не висим вечно.
func write(ctx context.Context, c *websocket.Conn, typ websocket.MessageType, data []byte) error {
	wctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err := c.Write(wctx, typ, data)
	if err != nil && !errors.Is(err, context.Canceled) {
		log.Printf("ws write: %v", err)
	}
	return err
}

func encode(buf []byte, n int, format string) ([]byte, websocket.MessageType) {
	ts := float64(time.Now().UnixMicro()) / 1000
	if format == "binary" {
		for range n {
			from, to := pair()
			buf = binary.LittleEndian.AppendUint32(buf, seq.Add(1))
			buf = binary.LittleEndian.AppendUint32(buf, from)
			buf = binary.LittleEndian.AppendUint32(buf, to)
			buf = binary.LittleEndian.AppendUint32(buf, amount())
			buf = binary.LittleEndian.AppendUint64(buf, math.Float64bits(ts))
		}
		return buf, websocket.MessageBinary
	}
	buf = append(buf, '[')
	for i := range n {
		if i > 0 {
			buf = append(buf, ',')
		}
		from, to := pair()
		buf = append(buf, `{"id":`...)
		buf = strconv.AppendUint(buf, uint64(seq.Add(1)), 10)
		buf = append(buf, `,"from":`...)
		buf = strconv.AppendUint(buf, uint64(from), 10)
		buf = append(buf, `,"to":`...)
		buf = strconv.AppendUint(buf, uint64(to), 10)
		buf = append(buf, `,"amount":`...)
		buf = strconv.AppendUint(buf, uint64(amount()), 10)
		buf = append(buf, `,"ts":`...)
		buf = strconv.AppendFloat(buf, ts, 'f', 3, 64)
		buf = append(buf, '}')
	}
	return append(buf, ']'), websocket.MessageText
}

// pair — два разных счёта; 20% событий приходятся на 100 «горячих» счетов (как в реальной жизни).
func pair() (uint32, uint32) {
	pick := func() uint32 {
		if rand.IntN(5) == 0 {
			return uint32(rand.IntN(100) + 1)
		}
		return uint32(rand.IntN(accounts) + 1)
	}
	from, to := pick(), pick()
	for to == from {
		to = pick()
	}
	return from, to
}

func amount() uint32 { return uint32(rand.IntN(100_000) + 1) }

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
