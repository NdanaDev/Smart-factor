# The whole Smart-Factor backend in one container, for local development and
# the demo: the API (4000) and the SIMULATION mocks VSDC (4001), lender (4002)
# and Zamtel (4003). PostgreSQL runs next to it (see docker-compose.yml).
# Build context: the repository root.
FROM node:22-alpine

WORKDIR /app

# Packages without dependencies.
COPY rules-engine ./rules-engine
COPY buyer-verification ./buyer-verification
COPY mock-services ./mock-services

# Packages with dependencies: install from the lockfiles first, so the layers cache.
COPY database/package.json database/package-lock.json ./database/
RUN cd database && npm ci --omit=dev --no-audit --no-fund
COPY database ./database

COPY api/package.json api/package-lock.json ./api/
RUN cd api && npm ci --omit=dev --no-audit --no-fund
COPY api ./api

COPY docker/run-all.mjs ./run-all.mjs

# Run as the image's unprivileged user, not root (#26). Nothing writes inside /app at run time.
USER node

EXPOSE 4000 4001 4002 4003
# Healthy while the API answers; it uses Node's fetch, so the check needs no extra tools in the image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "run-all.mjs"]
