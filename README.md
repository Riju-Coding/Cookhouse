# INhouseFM — Cookhouse Admin

An open-source operations platform for **institutional food service**: the vendors who run kitchens,
canteens and cafeterias for corporate campuses, and the client companies they serve.

Most food-service vendors still run on spreadsheets, chat groups and paper slips. Restaurant POS
systems and factory ERPs don't fit a business where **one vendor serves many client sites**, tracks
consumption meal by meal, transfers stock between sites, and has to show clients clean records.
INhouseFM is built for exactly that, with Indian defaults (INR, GST, Asia/Kolkata) out of the box.

It runs a live catering operation every day.

## What it does

| Area | Highlights |
| --- | --- |
| **Menus & meals** | Meal plans and structures, menu planning rules, combined and company menus, recipes, QR links for feedback |
| **Daily dispatch** | What goes to which site and meal, every day |
| **Stock management** | Opening → purchase → consumption → closing ledger with ₹ values; consumption split by meal, department and client site; a daily stock card in Excel (grouped by category, per-day sheets); every back-dated change is audited and older ones need approval |
| **Catalogue** | Ingredients, categories, brands, suppliers, tax templates, with name-linking so purchase sheets map to one master ingredient |
| **Companies & sites** | Client companies, buildings, cafeterias, contracts, compliances |
| **People & access** | Employees, attendance, recruitment, roles and permission sets, per-company access for vendor staff |
| **Workplace** | Ticketing, task manager, approvals, corporate calendar |
| **Email** | SMTP servers, delivery log, password reset |
| **DevOps** | Built-in release pipeline: Development → Testing (separate test database) → Live, with tester sign-off and engineering tickets |

## How it is built

- **Next.js 14** (App Router) and **TypeScript**, UI with Tailwind and shadcn/ui
- **PostgreSQL** with versioned SQL migrations (`db/migrations`) and **row-level security**: a platform
  operator, its vendors and their client companies each see only their own data
- **PGlite** (embedded Postgres) for local development and the test suite, so no database server is needed to start
- **Redis / BullMQ** for caching and background jobs (optional locally)
- **Vitest** test suite and a typecheck gate, run in CI on every push

Architecture, data model, security and release documents are in [`docs/`](docs/).

## Getting started

Requirements: Node.js 20+ and pnpm.

```bash
pnpm install
pnpm db:migrate     # create the schema in the embedded database (.data/)
pnpm dev            # http://localhost:3000
```

With no configuration the app uses the embedded database and development-only keys, which the app
refuses to use in production. Put settings in `.env.local` (ignored by git), for example:

| Variable | Purpose |
| --- | --- |
| `INHOUSE_DB_ENGINE`, `DATABASE_URL`, `DATABASE_MIGRATE_URL` | Use PostgreSQL instead of the embedded database |
| `INHOUSE_SESSION_SECRET`, `INHOUSE_ENCRYPTION_KEY` | Required in production; use separate values per environment |
| `REDIS_URL` | Cache and background jobs |
| `INHOUSE_SMTP_*` | Outgoing email |
| `NEXT_PUBLIC_FIREBASE_*` | Older pages that still read Firebase during the move to PostgreSQL |

Never commit real secrets. Production keys belong in your host's environment settings.

### Useful scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Run the app locally |
| `pnpm test` | Run the test suite (Vitest) |
| `pnpm typecheck` | TypeScript check |
| `pnpm build` | Production build |
| `pnpm db:migrate` | Apply database migrations |
| `pnpm worker:start` | Start the background job worker |

On Windows, run the tests from PowerShell or cmd.

## Project layout

```
app/            Next.js routes: admin pages (app/admin/*) and the API (app/api/v1/*)
components/     UI components
src/core/       Platform core: database, tenancy, auth and permissions, audit, email, cache
src/modules/    Business modules (vendor ERP and stock, people, workplace, ...)
db/migrations/  Versioned SQL migrations (never edit an applied one; add a new one)
tests/          Vitest suites, run against an embedded Postgres
docs/           Architecture, data model, security and release documents
```

## Contributing

Issues and pull requests are welcome.

1. Create a branch from `main`.
2. Keep changes focused. Add or update tests, and run `pnpm test` and `pnpm typecheck`.
3. Schema changes go in a **new** migration file.
4. Open a pull request describing what changed and how you tested it.

Changes reach production through the release pipeline: they are tested on the Testing environment
and signed off before going live (see [`docs/RELEASE_PROCESS.md`](docs/RELEASE_PROCESS.md)).

## License

[MIT](LICENSE)
