# How a change reaches users

Three environments, each with its own branch, site and database:

| Environment | Branch | Site | Database | Who uses it |
|---|---|---|---|---|
| Development | any branch (`feature/...`) | Vercel preview per push | test database | the developer |
| Testing | `staging` | `cookhouse-git-staging-…vercel.app` | `inhousefm_staging` (copy of live) | testers |
| Live | `main` | `cookhouse-ochre.vercel.app` | `inhousefm` | everyone |

Everything below is done from **Admin → DevOps → Release Pipeline**, except writing code.

## 1. Build
1. Create a branch from `staging`: `git switch staging && git pull && git switch -c feature/short-name`.
2. Commit and push. Every push runs **CI** (tests + typecheck, `.github/workflows/ci.yml`) and Vercel builds a private preview.
3. Schema changes go in a **new** file in `db/migrations/` (never edit an applied one; CI rejects that).

## 2. Send to testing
In **Development**, press **Send to testing** on the branch. It is merged into `staging`, and Vercel rebuilds the testing site against the test database (migrations run there first).

## 3. Test
1. When the testing site shows the new version, the developer opens **Ask testers to test this version**, writes what changed and what to check, and sets how many passes are needed.
2. Testers (role **QA Tester**) open the testing site, work through the checklist, and press **Pass** or **Fail**. A failure needs a reason.
3. Any failure blocks the release. Fix on the branch, send to testing again, start a new round.

## 4. Go live
When enough testers pass it, an approver (Lead Developer or super admin) presses **Go live**. `main` is moved to exactly the tested commit (fast-forward only), and Vercel deploys it. The release shows **Live** once Vercel finishes.

If Live has changes that are not in the release (for example a hotfix), Go live is refused: merge `main` into `staging`, test again, then go live.

## 5. Roll back
**Roll back** moves `main` back to the commit that was live before the release; Vercel redeploys it in minutes. Database migrations are **not** undone, so migrations must stay backward compatible (add columns/tables; remove things only in a later release).

## Refreshing test data
`node scripts/db-clone-to-staging.mjs --apply` copies live into `inhousefm_staging` (read-only on live). Takes about 10 minutes.

## One-time setup (owner)
- GitHub: create `staging` from `main`; create a fine-grained token (this repository only: Contents read/write, Actions read, Deployments read, Metadata read); add it in **DevOps & Releases → Integrations** and register the repository.
- Vercel: **Preview** `DATABASE_URL` points at `inhousefm_staging`; **Production** at `inhousefm`.
- Optional: protect `main` (require pull requests or allow only the pipeline token) so nothing reaches Live without testing.
