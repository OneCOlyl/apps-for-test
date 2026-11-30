FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
# Кэш зависимостей: собираем пустой main, потом реальный код.
RUN mkdir src && echo 'fn main(){}' > src/main.rs \
 && cargo build --release --locked && rm -rf src
COPY src ./src
RUN touch src/main.rs && cargo build --release --locked

FROM debian:bookworm-slim
COPY --from=build /src/target/release/payments-rust /usr/local/bin/payments
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/payments"]
