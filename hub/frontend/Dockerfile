FROM denoland/deno:2.9.4 AS build

WORKDIR /app
COPY hub/frontend/deno.json hub/frontend/deno.lock hub/frontend/package.json ./
RUN deno install --frozen
COPY hub/frontend/index.html hub/frontend/tsconfig.json hub/frontend/vite.config.ts ./
COPY hub/frontend/public ./public
COPY hub/frontend/src ./src
RUN deno task build

FROM nginx:1.29-alpine
LABEL org.opencontainers.image.source="https://github.com/GMkonan/honne" \
    org.opencontainers.image.title="Honne community website" \
    org.opencontainers.image.description="Anonymous browsing of opt-in Honne profiles"
COPY hub/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY hub/trusted-proxy.conf /etc/nginx/honne-trusted-proxy.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
    CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
