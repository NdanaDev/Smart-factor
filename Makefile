# Smart-Factor: containers, local services and tests. All integrations are SIMULATIONS.
# Run `make` for the list of targets.

SHELL := bash
.DEFAULT_GOAL := help

COMPOSE    := docker compose --project-directory docker -f docker/docker-compose.yml
DB_COMPOSE := docker compose --project-directory database -f database/docker-compose.yml

API_URL  ?= http://localhost:4000/api/v1
JOB      ?= credit-notes
SERVICE  ?=
DEVICE   ?=

# Throwaway PostgreSQL for tests, removed after each run
TEST_DB_NAME := sf-test-db
TEST_DB_PORT ?= 55432
TEST_DB_URL  := postgres://sftest:sftest-local-only@localhost:$(TEST_DB_PORT)/sftest

PLAIN_PACKAGES := rules-engine buyer-verification mock-services/vsdc mock-services/lender mock-services/zamtel

##@ General

.PHONY: help
help: ## Show this help
	@awk 'BEGIN {FS = ":.*## "} \
	  /^##@/ {printf "\n\033[1m%s\033[0m\n", substr($$0, 5)} \
	  /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

.PHONY: start
start: up web/node_modules ## Database, backend and web app together
	@echo "Web app: http://localhost:5173  (Ctrl-C stops it; 'make down' stops the rest)"
	@$(MAKE) --no-print-directory web

web/node_modules: web/package-lock.json
	cd web && npm ci
	@touch $@

.PHONY: install
install: ## Install dependencies (api, database, web, mobile)
	cd api && npm ci
	cd database && npm ci
	cd web && npm ci
	cd mobile && flutter pub get

.PHONY: env
env: docker/.env api/.env database/.env ## Create missing .env files (never overwrites)

# Order-only: an existing .env is left alone even if its example is newer.
docker/.env: | docker/.env.example
	@umask 077; sed -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$$(openssl rand -hex 24)|" \
	  -e "s|^JWT_SECRET=.*|JWT_SECRET=$$(openssl rand -hex 32)|" \
	  -e "s|^ZAMTEL_CALLBACK_SECRET=.*|ZAMTEL_CALLBACK_SECRET=$$(openssl rand -hex 32)|" $| > $@
	@echo "Created $@ with random secrets"

api/.env: | api/.env.example
	@umask 077; sed -e "s|^JWT_SECRET=.*|JWT_SECRET=$$(openssl rand -hex 32)|" \
	  -e "s|^ZAMTEL_CALLBACK_SECRET=.*|ZAMTEL_CALLBACK_SECRET=$$(openssl rand -hex 32)|" \
	  -e "s|^AUTH_DEV_CODES=.*|AUTH_DEV_CODES=true|" $| > $@
	@echo "Created $@ (AUTH_DEV_CODES=true)"

# Keeps the example password so it matches DATABASE_URL in api/.env.example.
database/.env: | database/.env.example
	@umask 077; cp $| $@
	@echo "Created $@"

##@ Whole backend in Docker (db :5433, API :4000, mocks :4001-4003)

.PHONY: build
build: docker/.env ## Build the backend image
	$(COMPOSE) build

.PHONY: up
up: docker/.env ## Build, start and wait for the API to answer
	$(COMPOSE) up -d --build
	@$(MAKE) --no-print-directory wait

.PHONY: down
down: docker/.env ## Stop the containers (data is kept)
	$(COMPOSE) down

.PHONY: restart
restart: docker/.env ## Restart the backend container
	$(COMPOSE) restart backend
	@$(MAKE) --no-print-directory wait

.PHONY: ps
ps: docker/.env ## Show container status
	$(COMPOSE) ps

.PHONY: logs
logs: docker/.env ## Follow logs (SERVICE=backend or db)
	$(COMPOSE) logs -f --tail=100 $(SERVICE)

.PHONY: wait
wait:
	@for i in $$(seq 60); do \
	  if curl -fsS $(API_URL)/health 2>/dev/null; then echo; exit 0; fi; sleep 1; \
	done; echo "API did not answer at $(API_URL)/health; see: make logs"; exit 1

.PHONY: health
health: ## Check the API health endpoint
	@curl -fsS $(API_URL)/health; echo

.PHONY: shell
shell: docker/.env ## Shell in the backend container
	$(COMPOSE) exec backend sh

.PHONY: psql
psql: docker/.env ## psql in the stack's database
	$(COMPOSE) exec db psql -U smartfactor -d smartfactor

.PHONY: job
job: docker/.env ## Run a job in the container (JOB=credit-notes)
	$(COMPOSE) exec backend node api/src/jobs/run.js $(JOB)

.PHONY: reset
reset: docker/.env ## DELETE the stack's database, then start fresh
	@read -p "Delete all data in the Docker stack? [y/N] " a; [ "$$a" = y ]
	$(COMPOSE) down -v
	@$(MAKE) --no-print-directory up

##@ Services on the host (for working on the backend)

.PHONY: db-up
db-up: database/.env ## Start PostgreSQL only (:5432), migrate and seed
	cd database && npm run db:up && npm run migrate && npm run seed

.PHONY: db-down
db-down: database/.env ## Stop that PostgreSQL (data is kept)
	$(DB_COMPOSE) down

.PHONY: db-reset
db-reset: database/.env ## DELETE that database and rebuild it
	@read -p "Delete all data in the local database? [y/N] " a; [ "$$a" = y ]
	cd database && npm run db:reset

.PHONY: dev
dev: api/.env db-up ## Run API and mocks together (Ctrl-C stops all)
	@$(MAKE) --no-print-directory -j4 run-vsdc run-lender run-zamtel run-api

.PHONY: run-api run-vsdc run-lender run-zamtel
run-api: api/.env ## API only (:4000)
	cd api && npm start

run-vsdc: ## Mock VSDC only (:4001)
	cd mock-services/vsdc && npm start

run-lender: ## Mock lender only (:4002)
	cd mock-services/lender && npm start

run-zamtel: api/.env ## Mock Zamtel only (:4003), secret from api/.env
	cd mock-services/zamtel && \
	  ZAMTEL_CALLBACK_SECRET="$$(sed -n 's/^ZAMTEL_CALLBACK_SECRET=//p' ../../api/.env)" npm start

##@ Apps

.PHONY: web
web: ## Admin web dev server (:5173)
	cd web && npm run dev

.PHONY: mobile
mobile: ## Run the Flutter app (DEVICE=id, API_URL=...)
	cd mobile && flutter run $(if $(DEVICE),-d $(DEVICE)) --dart-define=API_BASE_URL=$(API_URL)

##@ Tests

.PHONY: test
test: test-unit test-database test-api test-e2e test-web test-mobile ## Everything

.PHONY: test-unit
test-unit: ## Rules engine, buyer verification and mocks
	@set -e; for p in $(PLAIN_PACKAGES); do echo "== $$p"; (cd $$p && npm test); done

# $(call with_test_db,command): fresh database, migrated and seeded, then removed
define with_test_db
	@set -e; \
	docker run -d --name $(TEST_DB_NAME) -e POSTGRES_USER=sftest -e POSTGRES_PASSWORD=sftest-local-only \
	  -e POSTGRES_DB=sftest -p 127.0.0.1:$(TEST_DB_PORT):5432 postgres:16-alpine >/dev/null; \
	trap 'docker rm -fv $(TEST_DB_NAME) >/dev/null' EXIT; \
	for i in $$(seq 60); do docker exec $(TEST_DB_NAME) pg_isready -h 127.0.0.1 -U sftest -q && break; sleep 1; done; \
	(cd database && DATABASE_URL=$(TEST_DB_URL) node src/migrate.js && DATABASE_URL=$(TEST_DB_URL) node src/seed.js); \
	$(1)
endef

.PHONY: test-database
test-database: database/.env ## Schema tests (needs `make db-up` first)
	cd database && npm test

.PHONY: test-api
test-api: ## API tests on a throwaway database
	$(call with_test_db,cd api && TEST_DATABASE_URL=$(TEST_DB_URL) npm test)

.PHONY: test-e2e
test-e2e: ## End-to-end tests on a throwaway database
	$(call with_test_db,cd e2e && TEST_DATABASE_URL=$(TEST_DB_URL) npm test)

.PHONY: test-web
test-web: ## Web type check and tests
	cd web && npm run typecheck && npm test

.PHONY: test-mobile
test-mobile: ## Flutter analyze and tests
	cd mobile && flutter analyze --no-fatal-infos && flutter test
