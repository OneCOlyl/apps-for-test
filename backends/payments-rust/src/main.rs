//! payments-rust — реализация Payments Lab API на Rust.
//! tokio (work-stealing async runtime) + axum + sqlx + prometheus.
use std::{collections::HashMap, sync::LazyLock, time::Instant};

use axum::{
    Json, Router,
    extract::{MatchedPath, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use prometheus::{
    Encoder, HistogramOpts, HistogramVec, IntCounterVec, IntGauge, Opts, Registry, TextEncoder,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};

const BUCKETS: &[f64] = &[
    0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0,
];

struct Metrics {
    registry: Registry,
    req_total: IntCounterVec,
    req_duration: HistogramVec,
    pool_in_use: IntGauge,
}

static METRICS: LazyLock<Metrics> = LazyLock::new(|| {
    let registry = Registry::new();
    let req_total =
        IntCounterVec::new(Opts::new("http_requests_total", "HTTP requests"), &["method", "route", "status"]).unwrap();
    let req_duration = HistogramVec::new(
        HistogramOpts::new("http_request_duration_seconds", "HTTP latency").buckets(BUCKETS.to_vec()),
        &["method", "route"],
    )
    .unwrap();
    let pool_in_use = IntGauge::new("db_pool_in_use", "DB connections checked out").unwrap();
    registry.register(Box::new(req_total.clone())).unwrap();
    registry.register(Box::new(req_duration.clone())).unwrap();
    registry.register(Box::new(pool_in_use.clone())).unwrap();
    #[cfg(target_os = "linux")]
    registry
        .register(Box::new(prometheus::process_collector::ProcessCollector::for_self()))
        .unwrap();
    Metrics { registry, req_total, req_duration, pool_in_use }
});

// ---------- errors ----------

enum ApiError {
    BadRequest,
    NotFound,
    InsufficientFunds,
    Internal(sqlx::Error),
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        ApiError::Internal(e)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            ApiError::BadRequest => (StatusCode::BAD_REQUEST, "bad_request"),
            ApiError::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            ApiError::InsufficientFunds => (StatusCode::UNPROCESSABLE_ENTITY, "insufficient_funds"),
            ApiError::Internal(e) => {
                eprintln!("internal error: {e}");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal")
            }
        };
        (status, Json(json!({ "error": code }))).into_response()
    }
}

type ApiResult = Result<Response, ApiError>;

/// Тело читаем как произвольный JSON и валидируем вручную — так 400 одинаковый во всех языках.
fn parse_body(body: &[u8]) -> Result<Value, ApiError> {
    serde_json::from_slice(body).map_err(|_| ApiError::BadRequest)
}

fn field_i64(v: &Value, name: &str) -> Option<i64> {
    v.get(name).and_then(Value::as_i64)
}

// ---------- handlers ----------

async fn create_account(State(db): State<PgPool>, body: axum::body::Bytes) -> ApiResult {
    let v = parse_body(&body)?;
    let balance = field_i64(&v, "balance").filter(|b| *b >= 0).ok_or(ApiError::BadRequest)?;
    let (id,): (i64,) = sqlx::query_as("INSERT INTO accounts(balance) VALUES ($1) RETURNING id")
        .bind(balance)
        .fetch_one(&db)
        .await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "balance": balance }))).into_response())
}

async fn get_account(State(db): State<PgPool>, Path(id): Path<String>) -> ApiResult {
    let id: i64 = id.parse().map_err(|_| ApiError::BadRequest)?;
    let row: Option<(i64,)> = sqlx::query_as("SELECT balance FROM accounts WHERE id = $1")
        .bind(id)
        .fetch_optional(&db)
        .await?;
    let (balance,) = row.ok_or(ApiError::NotFound)?;
    Ok(Json(json!({ "id": id, "balance": balance })).into_response())
}

#[derive(Deserialize)]
struct TransferReq {
    from: i64,
    to: i64,
    amount: i64,
}

async fn transfer(State(db): State<PgPool>, headers: HeaderMap, body: axum::body::Bytes) -> ApiResult {
    let key = headers
        .get("idempotency-key")
        .and_then(|h| h.to_str().ok())
        .filter(|k| !k.is_empty() && k.len() <= 64)
        .ok_or(ApiError::BadRequest)?
        .to_owned();
    let t: TransferReq = serde_json::from_slice(&body).map_err(|_| ApiError::BadRequest)?;
    if t.amount <= 0 || t.from <= 0 || t.to <= 0 || t.from == t.to {
        return Err(ApiError::BadRequest);
    }

    // Drop без commit = rollback, поэтому `?` внутри транзакции безопасен.
    let mut tx = db.begin().await?;

    // 1. Идемпотентность через UNIQUE(idempotency_key).
    let inserted: Option<(i64,)> = sqlx::query_as(
        "INSERT INTO transfers(idempotency_key, from_id, to_id, amount) VALUES ($1,$2,$3,$4)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id",
    )
    .bind(&key)
    .bind(t.from)
    .bind(t.to)
    .bind(t.amount)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((id,)) = inserted else {
        let (id, from, to, amount): (i64, i64, i64, i64) =
            sqlx::query_as("SELECT id, from_id, to_id, amount FROM transfers WHERE idempotency_key = $1")
                .bind(&key)
                .fetch_one(&mut *tx)
                .await?;
        tx.commit().await?;
        return Ok((StatusCode::OK, Json(json!({ "id": id, "from": from, "to": to, "amount": amount })))
            .into_response());
    };

    // 2. Блокировки по возрастанию id — защита от deadlock.
    let order = if t.from < t.to { [t.from, t.to] } else { [t.to, t.from] };
    for acc in order {
        let delta = if acc == t.from { -t.amount } else { t.amount };
        let res = sqlx::query("UPDATE accounts SET balance = balance + $2 WHERE id = $1 AND balance + $2 >= 0")
            .bind(acc)
            .bind(delta)
            .execute(&mut *tx)
            .await?;
        if res.rows_affected() == 0 {
            let exists: Option<(i32,)> = sqlx::query_as("SELECT 1 FROM accounts WHERE id = $1")
                .bind(acc)
                .fetch_optional(&mut *tx)
                .await?;
            return Err(if exists.is_some() { ApiError::InsufficientFunds } else { ApiError::NotFound });
        }
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "from": t.from, "to": t.to, "amount": t.amount })))
        .into_response())
}

/// Целый query-параметр: нет → def; не число или < min → 400.
fn query_i64(q: &HashMap<String, String>, name: &str, def: i64, min: i64) -> Result<i64, ApiError> {
    match q.get(name).filter(|v| !v.is_empty()) {
        None => Ok(def),
        Some(v) => v.parse::<i64>().ok().filter(|n| *n >= min).ok_or(ApiError::BadRequest),
    }
}

/// Keyset-пагинация: WHERE id > after ORDER BY id. Не деградирует на дальних страницах, в отличие от OFFSET.
async fn list_accounts(State(db): State<PgPool>, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    let after = query_i64(&q, "after", 0, 0)?;
    let limit = query_i64(&q, "limit", 100, 1)?;
    if limit > 1000 {
        return Err(ApiError::BadRequest);
    }
    let rows: Vec<(i64, i64)> = sqlx::query_as("SELECT id, balance FROM accounts WHERE id > $1 ORDER BY id LIMIT $2")
        .bind(after)
        .bind(limit)
        .fetch_all(&db)
        .await?;
    let next = (rows.len() as i64 == limit).then(|| rows.last().map(|r| r.0)).flatten();
    let items: Vec<Value> = rows.iter().map(|(id, b)| json!({ "id": id, "balance": b })).collect();
    Ok(Json(json!({ "items": items, "next_after": next })).into_response())
}

async fn list_transfers(State(db): State<PgPool>, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    let before = query_i64(&q, "before", i64::MAX, 1)?;
    let limit = query_i64(&q, "limit", 50, 1)?;
    if limit > 1000 {
        return Err(ApiError::BadRequest);
    }
    let rows: Vec<(i64, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT id, from_id, to_id, amount, (extract(epoch FROM created_at) * 1000)::bigint
         FROM transfers WHERE id < $1 ORDER BY id DESC LIMIT $2",
    )
    .bind(before)
    .bind(limit)
    .fetch_all(&db)
    .await?;
    let next = (rows.len() as i64 == limit).then(|| rows.last().map(|r| r.0)).flatten();
    let items: Vec<Value> = rows
        .iter()
        .map(|(id, f, t, a, c)| json!({ "id": id, "from": f, "to": t, "amount": a, "created_at": c }))
        .collect();
    Ok(Json(json!({ "items": items, "next_before": next })).into_response())
}

async fn stats(State(db): State<PgPool>) -> ApiResult {
    let (accounts, total, transfers): (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM accounts), (SELECT coalesce(sum(balance),0)::bigint FROM accounts),
                (SELECT count(*) FROM transfers)",
    )
    .fetch_one(&db)
    .await?;
    Ok(Json(json!({ "accounts": accounts, "total_balance": total, "transfers": transfers })).into_response())
}

async fn metrics(State(db): State<PgPool>) -> Response {
    let m = &*METRICS;
    m.pool_in_use.set((db.size() as usize - db.num_idle()) as i64);
    let mut buf = Vec::new();
    TextEncoder::new().encode(&m.registry.gather(), &mut buf).unwrap();
    ([(header::CONTENT_TYPE, "text/plain; version=0.0.4")], buf).into_response()
}

async fn track(req: Request, next: Next) -> Response {
    let route = req.extensions().get::<MatchedPath>().map(|p| p.as_str().to_owned());
    let method = req.method().as_str().to_owned();
    let start = Instant::now();
    let res = next.run(req).await;
    if let Some(route) = route.filter(|r| r != "/metrics" && r != "/health") {
        // axum пишет параметры как {id} — совпадает с остальными языками
        METRICS.req_duration.with_label_values(&[&method, &route]).observe(start.elapsed().as_secs_f64());
        METRICS.req_total.with_label_values(&[&method, &route, res.status().as_str()]).inc();
    }
    res
}

#[tokio::main]
async fn main() {
    let pool_size: u32 = std::env::var("DB_POOL_SIZE").ok().and_then(|v| v.parse().ok()).unwrap_or(32);
    let db = PgPoolOptions::new()
        .max_connections(pool_size)
        .min_connections(pool_size)
        .connect(&std::env::var("DATABASE_URL").expect("DATABASE_URL"))
        .await
        .expect("db connect");

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/metrics", get(metrics))
        .route("/accounts", post(create_account).get(list_accounts))
        .route("/accounts/{id}", get(get_account))
        .route("/transfers", post(transfer).get(list_transfers))
        .route("/stats", get(stats))
        .route_layer(middleware::from_fn(track))
        .with_state(db);

    let port: u16 = std::env::var("PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(8080);
    // TcpListener::bind ставит backlog = 1024. Явно ставим 4096, как в Node (backlog) и Tomcat
    // (accept-count); реальный предел — net.core.somaxconn. Важно: в отличие от Go/Node/JVM,
    // Rust НЕ поднимает soft RLIMIT_NOFILE сам — лимит задаётся в compose.yaml (ulimits).
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.set_reuseaddr(true).unwrap();
    socket.bind(([0, 0, 0, 0], port).into()).unwrap();
    let listener = socket.listen(4096).unwrap();
    println!("payments-rust listening on :{port} (pool={pool_size})");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
        })
        .await
        .unwrap();
}
