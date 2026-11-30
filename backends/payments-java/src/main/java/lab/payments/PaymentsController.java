package lab.payments;

import static lab.payments.PaymentsApplication.error;

import java.util.List;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
public class PaymentsController {

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;

    PaymentsController(JdbcTemplate jdbc, TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.tx = tx;
    }

    /** Ошибка бизнес-логики внутри транзакции: откатывает её и превращается в HTTP-ответ. */
    static final class ApiError extends RuntimeException {
        final int status;

        ApiError(int status, String code) {
            super(code, null, false, false); // без stack trace — дёшево на горячем пути
            this.status = status;
        }
    }

    record Transfer(long id, long from, long to, long amount) {}

    @GetMapping("/health")
    String health() {
        return "ok";
    }

    @PostMapping("/accounts")
    ResponseEntity<?> createAccount(@RequestBody Map<String, Object> body) {
        Long balance = asLong(body.get("balance"));
        if (balance == null || balance < 0) throw new ApiError(400, "bad_request");
        Long id = jdbc.queryForObject("INSERT INTO accounts(balance) VALUES (?) RETURNING id", Long.class, balance);
        return ResponseEntity.status(201).body(Map.of("id", id, "balance", balance));
    }

    @GetMapping("/accounts/{id}")
    Map<String, Long> getAccount(@PathVariable String id) {
        long accId;
        try {
            accId = Long.parseLong(id);
        } catch (NumberFormatException e) {
            throw new ApiError(400, "bad_request");
        }
        List<Long> rows = jdbc.queryForList("SELECT balance FROM accounts WHERE id = ?", Long.class, accId);
        if (rows.isEmpty()) throw new ApiError(404, "not_found");
        return Map.of("id", accId, "balance", rows.getFirst());
    }

    @PostMapping("/transfers")
    ResponseEntity<Transfer> transfer(
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @RequestBody Map<String, Object> body) {
        Long from = asLong(body.get("from")), to = asLong(body.get("to")), amount = asLong(body.get("amount"));
        if (key == null || key.isEmpty() || key.length() > 64 || from == null || to == null || amount == null
                || amount <= 0 || from <= 0 || to <= 0 || from.equals(to)) {
            throw new ApiError(400, "bad_request");
        }

        return tx.execute(status -> {
            // 1. Идемпотентность через UNIQUE(idempotency_key).
            List<Long> inserted = jdbc.queryForList(
                    "INSERT INTO transfers(idempotency_key, from_id, to_id, amount) VALUES (?,?,?,?) "
                            + "ON CONFLICT (idempotency_key) DO NOTHING RETURNING id",
                    Long.class, key, from, to, amount);
            if (inserted.isEmpty()) {
                Transfer existing = jdbc.queryForObject(
                        "SELECT id, from_id, to_id, amount FROM transfers WHERE idempotency_key = ?",
                        (rs, i) -> new Transfer(rs.getLong(1), rs.getLong(2), rs.getLong(3), rs.getLong(4)), key);
                return ResponseEntity.ok(existing);
            }

            // 2. Блокировки строго по возрастанию id — защита от deadlock.
            long[] order = from < to ? new long[] {from, to} : new long[] {to, from};
            for (long acc : order) {
                long delta = acc == from ? -amount : amount;
                int updated = jdbc.update(
                        "UPDATE accounts SET balance = balance + ? WHERE id = ? AND balance + ? >= 0",
                        delta, acc, delta);
                if (updated == 0) {
                    boolean exists = !jdbc.queryForList("SELECT 1 FROM accounts WHERE id = ?", Integer.class, acc)
                            .isEmpty();
                    throw exists ? new ApiError(422, "insufficient_funds") : new ApiError(404, "not_found");
                }
            }
            return ResponseEntity.status(201).body(new Transfer(inserted.getFirst(), from, to, amount));
        });
    }

    /** Keyset-пагинация: WHERE id > after ORDER BY id. Не деградирует на дальних страницах, в отличие от OFFSET. */
    @GetMapping("/accounts")
    Map<String, Object> listAccounts(@RequestParam Map<String, String> q) {
        long after = queryLong(q.get("after"), 0, 0);
        long limit = queryLong(q.get("limit"), 100, 1);
        if (limit > 1000) throw new ApiError(400, "bad_request");
        List<Map<String, Long>> items = jdbc.query(
                "SELECT id, balance FROM accounts WHERE id > ? ORDER BY id LIMIT ?",
                (rs, i) -> Map.of("id", rs.getLong(1), "balance", rs.getLong(2)), after, limit);
        Map<String, Object> res = new java.util.HashMap<>();
        res.put("items", items);
        res.put("next_after", items.size() == limit ? items.getLast().get("id") : null);
        return res;
    }

    @GetMapping("/transfers")
    Map<String, Object> listTransfers(@RequestParam Map<String, String> q) {
        long before = queryLong(q.get("before"), Long.MAX_VALUE, 1);
        long limit = queryLong(q.get("limit"), 50, 1);
        if (limit > 1000) throw new ApiError(400, "bad_request");
        List<Map<String, Long>> items = jdbc.query(
                "SELECT id, from_id, to_id, amount, (extract(epoch FROM created_at) * 1000)::bigint "
                        + "FROM transfers WHERE id < ? ORDER BY id DESC LIMIT ?",
                (rs, i) -> Map.of("id", rs.getLong(1), "from", rs.getLong(2), "to", rs.getLong(3),
                        "amount", rs.getLong(4), "created_at", rs.getLong(5)),
                before, limit);
        Map<String, Object> res = new java.util.HashMap<>();
        res.put("items", items);
        res.put("next_before", items.size() == limit ? items.getLast().get("id") : null);
        return res;
    }

    /** Целый query-параметр: нет → def; не число или < min → 400. */
    private static long queryLong(String v, long def, long min) {
        if (v == null || v.isEmpty()) return def;
        try {
            long n = Long.parseLong(v);
            if (n < min) throw new ApiError(400, "bad_request");
            return n;
        } catch (NumberFormatException e) {
            throw new ApiError(400, "bad_request");
        }
    }

    @GetMapping("/stats")
    Map<String, Object> stats() {
        return jdbc.queryForMap("SELECT (SELECT count(*) FROM accounts) AS accounts, "
                + "(SELECT coalesce(sum(balance),0) FROM accounts) AS total_balance, "
                + "(SELECT count(*) FROM transfers) AS transfers");
    }

    @ExceptionHandler(ApiError.class)
    ResponseEntity<Map<String, String>> onApiError(ApiError e) {
        return ResponseEntity.status(e.status).body(error(e.getMessage()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Map<String, String>> onBadJson() {
        return ResponseEntity.badRequest().body(error("bad_request"));
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<Map<String, String>> onError(Exception e) {
        e.printStackTrace();
        return ResponseEntity.internalServerError().body(error("internal"));
    }

    private static Long asLong(Object v) {
        return (v instanceof Integer || v instanceof Long) ? ((Number) v).longValue() : null;
    }
}
