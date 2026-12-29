FROM node:22-alpine AS build
WORKDIR /workspace
COPY . .
RUN npm ci
ARG VITE_API_BASE_URL=http://localhost:3001/api/v1
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ARG VITE_SEAT_AVAILABILITY_WS_ENABLED=false
ENV VITE_SEAT_AVAILABILITY_WS_ENABLED=$VITE_SEAT_AVAILABILITY_WS_ENABLED
ARG VITE_WS_BASE_URL=
ENV VITE_WS_BASE_URL=$VITE_WS_BASE_URL
RUN npm run build -w @cinebook/web

FROM nginx:1.27-alpine
# SEC-LOG-01: Disable inherited main-context error_log (which appends raw request URI/Referer
# even on pre-server 400/414/431 errors) and http-context main access_log fallback.
# Pre-config syntax/startup errors still print directly to stderr; runtime HTTP 4xx/5xx
# telemetry is emitted strictly via cinebook_safe in /etc/nginx/conf.d/default.conf.
RUN sed -i \
      -e 's|^error_log[[:space:]]\+/var/log/nginx/error\.log[[:space:]]\+notice;|error_log  /dev/null crit;|' \
      -e 's|^[[:space:]]*access_log[[:space:]]\+/var/log/nginx/access\.log[[:space:]]\+main;|    access_log  off;|' \
      /etc/nginx/nginx.conf \
    && grep -Eq '^error_log[[:space:]]+/dev/null[[:space:]]+crit;$' /etc/nginx/nginx.conf \
    && grep -Eq '^[[:space:]]*access_log[[:space:]]+off;$' /etc/nginx/nginx.conf \
    && test "$(grep -Ec '^[[:space:]]*error_log[[:space:]]+' /etc/nginx/nginx.conf)" = 1 \
    && test "$(grep -Ec '^[[:space:]]*access_log[[:space:]]+' /etc/nginx/nginx.conf)" = 1 \
    && ! grep -Eq '^[[:space:]]*error_log[[:space:]]+/var/log/nginx/error\.log' /etc/nginx/nginx.conf \
    && ! grep -Eq '^[[:space:]]*access_log[[:space:]]+/var/log/nginx/access\.log[[:space:]]+main;' /etc/nginx/nginx.conf
COPY infra/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
EXPOSE 80
