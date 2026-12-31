# Developing and testing

Step-by-step for trying the app in GitHub Codespaces, what you can test at each stage, and
where keys go.

## 1. Open a codespace

1. On the repo page: **Code → Codespaces → Create codespace on main**.
2. The first start takes a few minutes. It installs Python, Node, the AWS CLI and every
   dependency, and creates `.env` from `.env.example` (practice shop, no keys).
3. Later, reopen the same codespace from **Code → Codespaces**. It stops after 30 idle
   minutes and keeps your files. Delete it when you're done with it.

## 2. Start the app

In the codespace terminal:

```bash
scripts/dev.sh
```

- The web app opens in a new browser tab (or **Ports** tab → "Web app", port 5173).
- The API runs on port 8000. Its interactive docs are at `/docs` on that port.
- Ports are private to your GitHub account unless you change their visibility.
- Ctrl+C stops both.

## 3. What you can test

| Setup | What works | What doesn't |
|---|---|---|
| **Nothing configured** (default) | **Book** tab end to end against the practice shop, including **Change or cancel** (open Thursday 12–7, Saturday 10–4; bookings reset when the server restarts). All automated tests: `uv run pytest` and `cd apps/web && npm test`. API docs at `:8000/docs`. | **Chat** tab loads, but every message shows "The front desk didn't answer", because there's no AI model. |
| **+ model access** (section 5) | Chat replies from Claude, booking into the practice shop. Real-model scenario tests: `uv run pytest -m scenario -v`. Terminal chat: `uv run --package agent-service python -m agent_service.chat --phone 4085550123`. | Real services and calendar (still the practice shop). |
| **+ Square sandbox** (section 6) | Both tabs use your Square sandbox: its services, hours and bookings, visible in the sandbox Square Dashboard. Read-only check: `uv run --package agent-service python -m agent_service.square.smoke`. | |
| **+ `ADMIN_PASSWORD`** | The owner's page at `/admin` on the web app: day schedule from the practice shop or Square, and (with model access) the booking assistant: "book Marcus 408-555-0142 beard trim Saturday 10am", "move Sam's Thursday to 2pm", "cancel Jo's 3pm". Manage → **Assistant payments key** makes a key for the payments API ([PAYMENTS_API.md](PAYMENTS_API.md)); locally it's kept in memory, so it's gone when the server restarts. | |
| **Consult tab** (no setup) | Live face guide on your camera (allow camera access), then a face profile and style picks: hair questions re-rank them, **Book this** carries the barber notes into the booking. The scan measures on the device; at the end it takes one photo, which goes to Claude to read hair type, thickness, current length and beard (needs model access, section 5; without it the hair questions just start blank). The photo isn't stored or logged. A style with a pencil sketch shows it first, then the shop's photos (sketches are `apps/web/public/style-art/<key>.webp`, 800×1000; add the key to `SKETCHED` in `src/lib/styleArt.ts`, which also matches them to styles). **Copy measurements** feeds the evaluation set in `services/agent/tests/consult_fixtures/`. Face tracking runs in a background worker (`tracker.ts`), set up as soon as the Consult tab opens, or on the page where the browser can't (`analyzer.ts`), set up on Start camera. The dev server and the build fetch the two models from Google once into `node_modules/.cache/face-models/` and serve them from our own site (`face-models.ts`); where Google can't be reached, the app loads them from there instead and the build says so. In development, a line under the camera shows how long each part of face tracking took to load (engine, face model, warm-up, hair model, hair warm-up), where it ran (worker or page, GPU or CPU) and how long you waited for it after the camera started (the picture stays behind a spinner until it is set up); the browser console has the same, and the API logs a `setup` line for every device. | Real photo reads: `uv run pytest -m scenario` checks the safe side only (no person, no guesses); try your own photo in the tab. |
| **Not built yet** | | Texting, deployed site, approvals, door lock, payments, style recommendations. |

## 4. Where keys go

Never commit keys. The app reads settings from environment variables first, then from
`.env` in the repo root.

| Where | Use it for | Lifetime |
|---|---|---|
| **Codespaces secrets** (recommended) | Anything you'll reuse: Square token, Anthropic key | Encrypted by GitHub; injected as environment variables into every codespace for this repo; override `.env` |
| **`.env`** in the repo root | Quick experiments and switches like `SQUARE_MODE` | Only on that machine or that one codespace; gitignored; gone when the codespace is deleted |

To add a Codespaces secret: <https://github.com/settings/codespaces> → **New secret** →
name and value → **Repository access**: `agentic-barbershop`. A running codespace only
sees new or changed secrets after you stop and restart it.

| Variable | What | Where to get it |
|---|---|---|
| `SQUARE_MODE` | `fake` (practice shop) or `live` (Square) | Your choice |
| `SQUARE_ENVIRONMENT` | `sandbox` or `production` | Your choice; stay on `sandbox` for testing |
| `SQUARE_ACCESS_TOKEN` | Square API token | Square Developer Console → your app → **Credentials** |
| `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_REFRESH_TOKEN` | Deployed with Square's free Appointments plan: the app's limited, "buyer-level" connection, used instead of the access token. Not needed against the sandbox | `python -m agent_service.square.authorize` ([infra/README.md](../infra/README.md)) |
| `SQUARE_LOCATION_ID` | Optional; which location to book into. Leave empty if the account has one location | Square Developer Console → your app → **Locations** |
| `MODEL_PROVIDER` | `bedrock` (default) or `anthropic` | Your choice |
| `AWS_PROFILE`, `AWS_REGION` | Which AWS sign-in and region to use for Bedrock | Section 5 |
| `BEDROCK_MODEL_ID` | Optional; default `global.anthropic.claude-sonnet-4-6` (Claude Sonnet 4.6) | Bedrock console → **Model catalog** |
| `SUGGESTIONS_MODEL_ID` | Optional; a faster model for the tappable reply suggestions in chat (a Haiku ID for your provider). Empty uses the main model | Bedrock console → **Model catalog** |
| `ANTHROPIC_API_KEY` | Claude without AWS | <https://console.anthropic.com> → API keys |
| `BUSINESS_NAME`, `VITE_BUSINESS_NAME` | Shop name the agent and web app show | Your choice |
| `VITE_BRAND_STATUS` | Optional; the small line next to the name in the header, like your hours. Default "Open for online booking" | Your choice |
| `VITE_BRAND_PALETTE` | Optional; the header ombre: `sky`, `sunset`, `matcha`, or `rotate` (default, eases through all three) | Your choice |
| `VITE_TURNSTILE_SITE_KEY` | Optional; Cloudflare Turnstile's site key (public). With it, the browser solves the bot check before chat and booking. Set `TURNSTILE_SECRET_KEY` on the server too, or nothing is checked | [Cloudflare](https://dash.cloudflare.com) → Turnstile |
| `VITE_BRAND_HOURS`, `VITE_BRAND_ADDRESS`, `VITE_BRAND_INSTAGRAM`, `VITE_BRAND_PHONE` | Optional; the shop card revealed by pulling the sheet down (address links to maps, Instagram to the profile, phone to a call). Each shows only when set | Your choice |
| `VITE_BRAND_EMAIL` | Contact email on the privacy and terms pages (`/privacy.html`, `/terms.html`); texting providers expect an address at your own domain. Phone is listed there too when set | Your choice |
| `TEXTING_MODE` | `off` (default), `fake` (prints texts in the terminal, including the booking code to type in) or `aws` (the stack sets this) | [TEXTING.md](TEXTING.md) |
| `SMS_ORIGINATION_IDENTITY`, `SMS_CONFIGURATION_SET` | The shop's texting number in AWS End User Messaging; empty keeps texting off | [TEXTING.md](TEXTING.md) |
| `OWNER_MOBILE` | Your own phone: texts clients send to the shop number are forwarded here | Your choice |
| `VERIFICATION_SECRET` | Optional; signs the booking codes. Empty derives one from the Square access token | Your choice |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | Deployed only; leave empty in a codespace. Turns on Square's booking webhook so cancellations made in the Square app also text the client and the waitlist ([infra/README.md](../infra/README.md)) | Square Developer Dashboard → Webhooks → your subscription |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile's secret key (SecureString). With it, chat, reply suggestions, photo reads, booking, booking codes and the waitlist need a solved bot check; pair it with the site key below. Empty: no check | [Cloudflare](https://dash.cloudflare.com) → Turnstile |
| `AI_PAUSED` | Set to `true` by the usage alarm when AI calls run away, or by you: chat, reply suggestions and photo reads answer "paused" while booking keeps working. Delete it and reload to turn AI back on ([AWS.md](AWS.md)) | Set by the stack |
| `SITE_URL`, `REMINDER_HOUR`, `WAITLIST_DAYS` | The booking site linked from texts; the shop-time hour day-before reminders go out (default 10); how many days ahead full days get a waitlist (default 21) | Your choice |
| `PAYMENT_HANDLES` | How clients pay you, as the day-after payment reminder words it ("Venmo @your-name or Zelle (555) 123-4567"). Empty sends no payment reminders | Your choice |
| `UNPAID_ALLOWED`, `PAYMENTS_TRACKED_FROM`, `UNPAID_CONTACT` | How many unpaid earlier cuts a client can owe and still book online, with a heads-up (default 2); one more stops online booking (site and chat). Only cuts from `PAYMENTS_TRACKED_FROM` (YYYY-MM-DD, the day you started marking payments) count; until it's set, nothing is checked. `UNPAID_CONTACT` is how a client who already paid gets it cleared, as those messages word it ("text <your name> or DM @<handle> on Instagram"; default "DM us on Instagram") | Your choice |
| `ADMIN_PASSWORD` | Owner's sign-in for the admin page (`/admin`), 12+ characters. Empty turns admin off | Your choice; a passphrase from your password manager |
| `ADMIN_PASSWORD_HASH` | The same, as a salted scrypt hash: `uv run python -m agent_service.admin_password` asks for the password and prints it. With it set, `ADMIN_PASSWORD` is ignored. Use it when deployed | The command's output |

Deployed, these live in SSM Parameter Store in each AWS account ([AWS.md](AWS.md)); `.env`
and Codespaces secrets are for development only.

## 5. Model access (for Chat)

Pick one.

**Claude on AWS Bedrock** (recommended; the same accounts the app deploys to): follow
[AWS.md](AWS.md) parts 1–5. In short: sign in once with `aws configure sso
--use-device-code`, then set `MODEL_PROVIDER=bedrock` and `AWS_PROFILE=beta`. When the
sign-in expires: `aws sso login --sso-session shop --use-device-code`.

**Anthropic API key** (no AWS, quickest): set `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`
as Codespaces secrets.

## 6. Square sandbox (for real Square data)

1. At <https://developer.squareup.com>, open (or create) your app and switch to **Sandbox**.
2. From the sandbox test account, open the **Square Dashboard** and set up Appointments
   with one team member bookable online. The sandbox dashboard often has no screens for
   services, so copy your real ones in step 5 instead.
3. Copy the sandbox **access token** into the Codespaces secret `SQUARE_ACCESS_TOKEN`,
   and set `SQUARE_MODE=live` and `SQUARE_ENVIRONMENT=sandbox`. The app uses the
   account's only location automatically; set `SQUARE_LOCATION_ID` only if there are
   several. The token and location must come from the same account: a production
   location ID with a sandbox token fails with "Location not found", and the check below
   lists the right IDs.
4. Restart the codespace, then run the read-only check:
   `uv run --package agent-service python -m agent_service.square.smoke`. It should list
   your services and the next open times.
5. Copy your real shop's services and hours into the sandbox:

   ```bash
   uv run --package agent-service python -m agent_service.sandbox_copy
   ```

   It asks for your **production** access token (Developer Console → your app →
   Production), which it only reads with and never saves, shows what it will change, and
   asks before writing to the sandbox. Each copied service's description starts with
   "Sandbox copy", so the Book tab shows which shop you're on. Services are matched by
   name, so run it again after changing services or hours in Square; sandbox-only
   services are removed. Staff availability and booking rules (how far ahead clients may
   book) aren't copied: Square's API can't set them.

Never point a development setup at `production` until the app is deployed and tested:
bookings made there are real.

## 7. Before you push

```bash
uv run ruff check . && uv run ruff format --check . && uv run pytest
cd apps/web && npm run typecheck && npm test && npm run build
```

CI runs the same checks on every pull request.
