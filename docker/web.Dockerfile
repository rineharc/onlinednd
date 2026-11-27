# Player web app: static build served by nginx (runs as non-root on 8080).
# nginx also forwards /api, /ws and /uploads to the game server, so the
# browser talks to a single origin.

FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN npm ci --workspace @onlinednd/web --no-audit --no-fund
COPY packages/shared/src packages/shared/src
COPY packages/web packages/web
RUN npm run build --workspace @onlinednd/web

FROM nginxinc/nginx-unprivileged:1.30-alpine
# Where nginx forwards API/WebSocket traffic. Override per environment.
ENV SERVER_URL=http://server:3000
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/packages/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
