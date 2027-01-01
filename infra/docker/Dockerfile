# syntax=docker/dockerfile:1.7
# One build, six images: api, worker, migrate, pdf, web, backup (§26.1, §34.3). Versions are fixed; never "latest".
ARG NODE_IMAGE=node:22.23.0-bookworm-slim
ARG CADDY_IMAGE=caddy:2.10.2-alpine
# The API image needs Tesseract (Slice 3). Ubuntu 24.04 ships Tesseract 5.3.4, the version the
# masking check was tested with; Node is copied in from the pinned Node image.
ARG UBUNTU_IMAGE=ubuntu:24.04
# The PDF renderer (Slice 4) uses Playwright's own image, so Chromium matches playwright-core exactly.
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble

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
RUN pnpm --filter @newwin/contracts --filter @newwin/integrations --filter @newwin/documents --filter @newwin/finance-engine build \
 && pnpm --filter @newwin/api --filter @newwin/worker --filter @newwin/pdf --filter @newwin/web build
# Production-only node_modules per image. Legacy deploy re-reads registry metadata for the
# workspace packages, so it gets the same optional CA as the install step.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm --filter @newwin/api deploy --prod --legacy --prefer-offline /out/api \
 && pnpm --filter @newwin/worker deploy --prod --legacy --prefer-offline /out/worker \
 && pnpm --filter @newwin/database deploy --prod --legacy --prefer-offline /out/database \
 && pnpm --filter @newwin/pdf deploy --prod --legacy --prefer-offline /out/pdf

FROM ${NODE_IMAGE} AS node-bin

FROM ${UBUNTU_IMAGE} AS api
# One thread for each reading: with more, Tesseract's threads wait for each other under the CPU limit, and a card takes 3 times as long.
ENV NODE_ENV=production PORT=3000 OCR_COMMAND=tesseract OMP_THREAD_LIMIT=1
# Tesseract runs the Aadhaar masking check on every uploaded image (Slice 3, §27.11). English data only.
# poppler-utils (pdftoppm) renders an e-Aadhaar PDF in memory for walk-in verification (decision 0011).
# The stock "ubuntu" user (uid 1000) is replaced by "node" so file ownership matches the other images.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng poppler-utils ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && tesseract --version \
 && pdftoppm -v \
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

# PDF renderer (§23.2): Chromium with JavaScript off and every outside request aborted, on the
# internal data network only. Noto Sans Tamil and Noto Serif Tamil come from fonts-noto-core (§23.5).
FROM ${PLAYWRIGHT_IMAGE} AS pdf
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && fc-list | grep -q "Noto Sans Tamil" && fc-list | grep -q "Noto Serif Tamil"
ENV NODE_ENV=production PORT=3100 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY --from=build --chown=pwuser:pwuser /out/pdf /app
USER pwuser
EXPOSE 3100
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3100/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/server.js"]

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

# Backup service (Slice 9, §34.4): pg_basebackup and psql 16 (the database's major version; Ubuntu
# 24.04 ships PostgreSQL 16), age to encrypt to the two named people's public keys, rclone to copy
# to the Google Shared Drive.
FROM ${UBUNTU_IMAGE} AS backup
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 age rclone jq curl ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && pg_basebackup --version | grep -q " 16\." \
 && age --version && rclone version | head -1
COPY infra/backup/lib.sh /usr/local/lib/newwin-backup/lib.sh
COPY infra/backup/backup-run infra/backup/backup-loop /usr/local/bin/
CMD ["backup-loop"]
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --start-interval=5s --retries=3 \
  CMD ["sh", "-c", "test -f \"${BACKUP_DIR:-/backup}/.newwin-second-disk\""]
