# Relay — single-binary Cloud Run image.
# Build stage compiles the Go server; the final stage carries only the binary
# and the static console, so the image stays small and has no shell.
FROM golang:1.24-bookworm AS build

WORKDIR /src

# Dependencies first: this layer is cached until go.mod changes.
COPY go.mod ./
RUN go mod download

COPY api ./api
COPY cmd ./cmd

RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/relay ./cmd/relay

FROM gcr.io/distroless/static-debian12:nonroot

WORKDIR /app

COPY --from=build /out/relay /app/relay
COPY assets ./assets
COPY index.html map.html fleet.html supplies.html requests.html agents.html reports.html about.html ./

ENV PORT=8080 \
    RELAY_ROOT=/app

EXPOSE 8080

USER nonroot:nonroot

ENTRYPOINT ["/app/relay"]
