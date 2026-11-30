package lab.payments;

import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Duration;
import java.util.Map;
import java.util.Set;
import javax.sql.DataSource;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.servlet.HandlerMapping;

@SpringBootApplication
public class PaymentsApplication {

    public static void main(String[] args) {
        SpringApplication.run(PaymentsApplication.class, args);
    }

    /** Те же имена и бакеты метрик, что в Go/Node/Rust. */
    private static final Duration[] BUCKETS = {
        Duration.ofNanos(500_000), Duration.ofMillis(1), Duration.ofNanos(2_500_000), Duration.ofMillis(5),
        Duration.ofMillis(10), Duration.ofMillis(25), Duration.ofMillis(50), Duration.ofMillis(100),
        Duration.ofMillis(250), Duration.ofMillis(500), Duration.ofSeconds(1), Duration.ofMillis(2500),
        Duration.ofSeconds(5),
    };
    private static final Set<String> SKIP = Set.of("/metrics", "/health");

    @Bean
    OncePerRequestFilter metricsFilter(MeterRegistry registry) {
        return new OncePerRequestFilter() {
            @Override
            protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
                    throws ServletException, IOException {
                long start = System.nanoTime();
                try {
                    chain.doFilter(req, res);
                } finally {
                    Object pattern = req.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
                    String route = pattern == null ? null : pattern.toString();
                    if (route != null && !SKIP.contains(route)) {
                        Timer.builder("http.request.duration")
                                .tags("method", req.getMethod(), "route", route)
                                .serviceLevelObjectives(BUCKETS)
                                .register(registry)
                                .record(Duration.ofNanos(System.nanoTime() - start));
                        Counter.builder("http.requests")
                                .tags("method", req.getMethod(), "route", route, "status", Integer.toString(res.getStatus()))
                                .register(registry)
                                .increment();
                    }
                }
            }
        };
    }

    @Bean
    Gauge poolInUse(MeterRegistry registry, DataSource ds) {
        HikariDataSource hikari = (HikariDataSource) ds;
        return Gauge.builder("db.pool.in.use", hikari,
                        h -> h.getHikariPoolMXBean() == null ? 0 : h.getHikariPoolMXBean().getActiveConnections())
                .register(registry);
    }

    static Map<String, String> error(String code) {
        return Map.of("error", code);
    }
}
