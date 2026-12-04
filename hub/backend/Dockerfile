FROM golang:1.26-alpine AS build

WORKDIR /src
COPY hub/backend/go.mod hub/backend/go.sum ./
RUN go mod download
COPY hub/backend/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /hub .

FROM alpine:3.23
LABEL org.opencontainers.image.source="https://github.com/GMkonan/honne" \
    org.opencontainers.image.title="Honne community hub" \
    org.opencontainers.image.description="Optional public profiles and community directory"
RUN addgroup -S honne && adduser -S -G honne honne \
    && mkdir -p /data && chown honne:honne /data
COPY --from=build /hub /usr/local/bin/hub
ENV PORT=8080 SQLITE_PATH=/data/hub.db
USER honne
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["hub"]
CMD ["serve"]
