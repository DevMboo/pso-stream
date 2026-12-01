# syntax=docker/dockerfile:1
# PSO Stream web: the FEI is built with the PSO pipeline (Rspack, no Vite) in a Linux container, then served by an unprivileged nginx
# that also proxies /api (HTTP and the PSO Channels WebSocket) to the orchestrator on the internal network.
FROM node:24.18.0-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY vendor ./vendor
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx pso-frontend generate && npm run build

FROM nginxinc/nginx-unprivileged:1.29.3-alpine
COPY --chown=nginx:nginx deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build --chown=nginx:nginx /app/dist /usr/share/nginx/html
# runtime configuration written by `pso frontend:config --site deploy/site --fei fei-stream --auth none --api-base /api --channels-path /api/channels`
COPY --chown=nginx:nginx deploy/site/pso-runtime-config.json /usr/share/nginx/html/pso-runtime-config.json
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
