# Working in this repo

## Ground rules
- Square is the system of record for bookings, customers and payments. Never store a second copy of a booking as truth; read it from Square.
- All slot times are shown and parsed in `BUSINESS_TIMEZONE` and sent to Square as UTC (RFC 3339). Test any time handling with a fixed timezone.
- Secrets come from environment variables (locally `.env`, deployed from SSM Parameter Store). Never hardcode keys.
- Texts go through AWS End User Messaging SMS (`agent_service.texting`): transactional only, never marketing, and appointment texts only to clients with "Text consent" on their Square profile. Replies arrive on an SNS topic.
- Keep the repo anonymous: never name the business, its site or the barber in code, docs or tests. Business details come from config at runtime.

## Workflow
- Small PRs: one capability each, with tests. Keep the README roadmap checklist and the
  architecture diagram's `planned` class in sync with what a PR ships.
- Before pushing: `uv run ruff check . && uv run ruff format --check . && uv run pytest`.
- After changing the agent's prompt or tools, also run `uv run pytest -m scenario` (real model).
- No AI attribution in commits or PRs: no `Co-Authored-By` trailers, session links or "Generated with" footers.
- One focused commit per PR where possible; squash fixups before pushing.

## Layout
- `scripts/dev.sh`: starts the API (:8000) and web app (:5173) together. `.devcontainer/` sets up Codespaces. `docs/DEVELOPING.md` is the developer SOP, `docs/AWS.md` and `docs/TEXTING.md` the account setup; keep them in sync with settings, setup and infra changes.
- `services/agent/`: Python 3.13, FastAPI, Strands agents. Package `agent_service` under `src/`.
- `apps/web/`: React + Vite + TypeScript + Tailwind + shadcn/ui (`components.json`; add components with `npx shadcn@latest add <name>`). Before pushing web changes: `npm run typecheck && npm test && npm run build` in `apps/web`. Mobile first: check new screens at 375px wide (iPhone SE) in light and dark; touch targets are 44px on touch screens (`pointer-coarse:`), and the shell (`components/shell.ts`) keeps content clear of the notch and home bar.
- `infra/`: AWS CDK in TypeScript; `infra/README.md` has the deploy steps. Before pushing infra changes: `npm run typecheck && npm test` in `infra`. Deployed code runs `agent_service.aws_lambda` under `/api`.
