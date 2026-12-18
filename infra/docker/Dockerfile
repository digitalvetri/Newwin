# syntax=docker/dockerfile:1.7
# One build, four images: api, worker, migrate, web (§26.1, §34.3). Versions are fixed; never "latest".
ARG NODE_IMAGE=node:22.23.0-bookworm-slim
ARG CADDY_IMAGE=caddy:2.10.2-alpine
# The API image needs Tesseract (Slice 3). Ubuntu 24.04 ships Tesseract 5.3.4, the version the
# masking check was tested with; Node is copied in from the pinned Node image.
ARG UBUNTU_IMAGE=ubuntu:24.04

FROM ${NODE_IMAGE} AS build
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
COPY . .
# An optional extra CA (for builds behind a TLS-inspecting proxy) is passed as a build secret,
# never baked into a layer.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile
RUN pnpm --filter @newwin/contracts --filter @newwin/integrations build \
 && pnpm --filter @newwin/api --filter @newwin/worker --filter @newwin/web build
# Production-only node_modules per image. Legacy deploy re-reads registry metadata for the
# workspace packages, so it gets the same optional CA as the install step.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm --filter @newwin/api deploy --prod --legacy --prefer-offline /out/api \
 && pnpm --filter @newwin/worker deploy --prod --legacy --prefer-offline /out/worker \
 && pnpm --filter @newwin/database deploy --prod --legacy --prefer-offline /out/database

FROM ${NODE_IMAGE} AS node-bin

FROM ${UBUNTU_IMAGE} AS api
ENV NODE_ENV=production PORT=3000 OCR_COMMAND=tesseract
# Tesseract runs the Aadhaar masking check on every uploaded image (Slice 3, §27.11). English data only.
# The stock "ubuntu" user (uid 1000) is replaced by "node" so file ownership matches the other images.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && tesseract --version \
 && (userdel -r ubuntu 2>/dev/null || true) \
 && useradd --uid 1000 --create-home --shell /usr/sbin/nologin node
COPY --from=node-bin /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build --chown=node:node /out/api /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production WORKER_HEARTBEAT_FILE=/tmp/worker-heartbeat
WORKDIR /app
COPY --from=build --chown=node:node /out/worker /app
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=4 CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]

# One-shot: applies migrations and seeds (and DUMMY demo data only when asked, never in production).
FROM ${NODE_IMAGE} AS migrate
WORKDIR /app
COPY --from=build --chown=node:node /out/database /app
USER node
ENTRYPOINT ["node_modules/.bin/tsx", "src/cli.ts"]
CMD ["migrate"]

FROM ${CADDY_IMAGE} AS web
COPY infra/docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=5s --retries=6 CMD ["wget", "-qO-", "http://127.0.0.1/proxy-health"]
