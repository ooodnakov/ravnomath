# AGENTS.md

Non-derivable invariants, commands, and gotchas for working on AnyMath (`Математика`).
If docs or rules diverge from live code, trust the live code and call out the discrepancy explicitly.

## Commands

```sh
bun install          # Bun 1.4+ (bun.lock); package manager, runtime, and test runner
bun run dev          # http://localhost:5173 — Vite + real Hono API on PGlite (.dev/pgdata)
bun run start        # bun server/app.ts — production server on :8095
bun run doctor       # Check dependencies, configuration, local content and readiness without sending notifications
bun run typecheck    # Client, server/Vite and tests (including TSX and E2E)
bun run test         # Bun test suites in tests/; test:unit, test:integration and test:watch also available
bun run test:e2e     # Isolated Playwright desktop + mobile flows (install Chromium first)
bun run check:fast   # Typechecks and unit tests
bun run build        # bun run typecheck && vite build into dist/
bun run check        # typecheck + test + build in one cross-platform command (prefer on Windows)
bun run mcp:smoke    # Read-only by default; --write for disposable entities, --review for explicit review
bun run s3:smoke     # Read-only by default; --write for upload round trip
bun run content:check # Validate external content without writing it
bun run db:status    # Local PGlite only, stop dev first; db:new <name> creates a numbered migration
```

- Run a single test suite while iterating (`bun test tests/<name>.test.ts`), then run `bun run check` once after the final edit.
- `bun run lint` (Biome), `bun run deadcode` / `bun run deps:check` (Knip). Format only the files you change; `bun run format` rewrites the configured tree.

## Critical Invariants

- **Server-side grading only.** `sanitizeHomework` strips `answer`, `rubric`, and `modelAnswer` from student/public payloads. On `needs_revision` submissions, answer keys and auto-grade verdicts stay hidden until finalized as `reviewed`.
- **Safe math engine & single HTML boundary.** Algebraic `expression` grading uses pure-TS recursive-descent `shared/math/expression.ts` (zero `eval`/`new Function`). Math rendering (`$...$` / `$$...$$`) goes exclusively through `MathText` / `MathFormula` (`src/math/MathText.tsx` with `katex.renderToString(..., { trust: false, throwOnError: false })`) — it is the sole `dangerouslySetInnerHTML` boundary.
- **UI & copy rules.** Cool paper (`#eef1f3`), white surfaces, graphite text (`#151b20`), single cobalt accent (`#1f4fd8`), Literata headings + Golos Text UI, notebook gutter. Russian copy, **no emoji, no exclamation marks (`!`), no `text-transform: uppercase`, no gradients or glows**, tap targets ≥ 44px. UI labels use «Уроки» while keeping `/notes`, `/api/notes`, and `content/notes/` backward-compatible.
- **Auth, RBAC & secret hygiene.** Cookie sessions (`HttpOnly`, `SameSite=Lax`, 30d TTL), Argon2id/scrypt passwords (`server/shared/password.ts`), `sha256` + `timingSafeEqual` for bearer secrets (minimum 32 chars). Teachers are strictly scoped to linked `teacher_students`; student MCP tokens are strictly self-scoped. PDF downloads enforce `Content-Security-Policy: default-src 'none'; sandbox`.
- **Public repo hygiene.** Never hardcode personal domains, server hostnames, local filesystem paths, emails, or Telegram handles — configure them via `.env` (see `.env.example` and `server/shared/host-routing.ts` `<meta>` injection).
- **Migrations & backward compatibility.** Every SQL file in `server/migrations/` must be idempotent (`IF NOT EXISTS`), work on both Postgres 16 and PGlite, and stay mirrored in `scripts/schema.sql`. Readers must tolerate older submissions missing optional fields.
- **FSRS mastery & revision accounting.** Auto-graded items update `topic_mastery` on submit; manually graded open items update mastery once on the first `finalize` into `reviewed` (never double-count on re-finalize).
- **Whole-work OCR pull-worker.** Submitting attachments enqueues an `ocr_homework` job skipped by the in-process worker; external GPU workers (`scripts/ocr-worker/worker.py`) claim jobs over outbound HTTPS via `OCR_WORKER_SECRET` without ever receiving answer keys, and the server computes `autoCheck` authoritatively without mutating student scores.
- **No Vercel or Neon.** Production is Docker Compose (`oven/bun:1-alpine`, port `8095`) with PostgreSQL 16 and optional S3-compatible storage (local `/data/uploads` fallback).

## Architecture Map

- `src/` — React 19 + strict TS + Base UI + Vite 8 (`landing/`, `workspace/`, `platform/`, `student/`, `notes/`, `teacher/`, `admin/`, `math/`).
- `server/` — Bun Hono modular monolith (`app.ts`, `app-hono.ts`, `db.ts`, `migrate.ts`, `migrations/`, `modules/*`, `shared/*`, `mcp*.ts`, `notes-sync.ts`).
- `lib.ts` re-exports `shared/homework/` validation, flattening, grading and sanitization. Pure math parsers live under `shared/math/`; React rendering stays in `src/math/`.
- `dev/dev-api.ts` — Vite dev middleware mounting the real Hono app on PGlite (`.dev/pgdata`, `.dev/uploads`) with `content/notes/` watcher and demo accounts (`admin|teacher|student|student2@math.local`, password `demo1234`, dev admin fallback `local-dev-admin-secret-0123456789abcdef`).
- `tests/` — Bun test suites (`*.test.ts`) using `tests/helpers/db.ts` (`createMigratedTestDb` in-memory PGlite snapshot for fast isolated DB tests).
- `content/` — gitignored external content directory (optional): Markdown+KaTeX lessons (`notes/`), starter question bank (`bank/starter-bank.json`), and seed homework (`homeworks/homework-01.json`); configurable via `CONTENT_DIR` / `NOTES_DIR` / `STARTER_BANK_PATH` / `INITIAL_HOMEWORK_PATH` (`CONTENT_HOST_DIR` in Docker Compose).
- `scripts/`, `deploy/`, `plugins/anymath/` — CLI tools, OCR pull-worker, local material scrapers (`scripts/library/` → gitignored `library/` + `.venv/`), deployment/backup/health-check scripts, and MCP plugin package.

## Verification & Deploy

- Final verification: `bun run check`. For UI edits, verify real rendered surfaces at `1440×900` and `390×844` (no horizontal scroll, visible focus, ≥ 44px tap targets). For server/MCP changes, test live against `bun run dev` / `bun run mcp:smoke`.
- Deploying on the production host after pushing `main`: `./deploy/backup.sh` verifies a restore by default. `./deploy/update.sh` fast-forwards clean `main`, builds, replaces and checks the service. Failed replacements attempt image rollback only, never DB or content rollback. See `docs/deployment.md`.

## Gotchas

- **TypeScript:** `tsconfig.base.json` is shared by the client, server and test projects. `tsconfig.tests.json` includes TSX, Playwright config and `e2e/`. Use explicit extensions in relative imports outside `src/`.
- **Dev data:** stop Vite before using the local PGlite CLI. Use `ANYMATH_DEV_DIR` to isolate runs; `dev:reset --confirm` moves the old database aside. Never point development at production storage or delivery credentials.
- **Windows PowerShell 5.1:** avoid `&&`/`||` chaining in shell commands (use `bun run check` or `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`).
- **Vite cache:** after rapid edits Vite can occasionally serve stale modules; restart `bun run dev` if a change does not show up.
- **ARM64 Docker targets:** avoid x86-only native dependencies in server/runtime packages.
- **Scraped library:** `library/` and `.venv/` are gitignored local-only scraper outputs; never commit scraped third-party materials.

## Keeping This File Current

Keep `AGENTS.md` under **15 KB (≤ 150 lines)** so it stays inline in Antigravity's rules budget. Update only changed commands, invariants, or gotchas — never turn it into a file tree, route table, or changelog (detailed user-facing docs belong in `README.md`).
