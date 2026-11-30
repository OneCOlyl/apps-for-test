FROM golang:1-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /feed .

FROM gcr.io/distroless/static-debian12
COPY --from=build /feed /feed
EXPOSE 8080
ENTRYPOINT ["/feed"]
