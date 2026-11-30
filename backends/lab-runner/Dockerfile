FROM golang:1-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /runner .

# Берём готовый образ k6: runner запускает его бинарь как подпроцесс (без docker.sock).
FROM grafana/k6:latest
USER root
COPY --from=build /runner /usr/local/bin/runner
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/runner"]
