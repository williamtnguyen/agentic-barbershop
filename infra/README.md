# infra

AWS CDK (TypeScript) for the deployed shop. Account setup comes first:
[docs/AWS.md](../docs/AWS.md).

| Stack | What | Deployed by |
|---|---|---|
| `Shop-<stage>` | Agent service on Lambda (arm64, Python 3.13) behind an HTTP API; web app on S3 + CloudFront, which also routes `/api/*` to the API | You at first, then the pipeline |
| `GithubDeploy` | GitHub's OIDC provider and the `github-deploy` role the pipeline assumes; only this repo's GitHub environment of the same name can use it | You, once per account |

`<stage>` is `beta` (Square sandbox) or `prod` (Square production), one per AWS account.
Every command takes `-c stage=<stage>` and the matching `--profile`.

## Settings and secrets

The Lambda reads every parameter under `/agentic-barbershop/` in Parameter Store at cold
start, named after the setting it sets. They override the stack's defaults
(`SQUARE_MODE=live`, `SQUARE_ENVIRONMENT` per stage, `MODEL_PROVIDER=bedrock`).

| Parameter | Type | Needed |
|---|---|---|
| `/agentic-barbershop/SQUARE_ACCESS_TOKEN` | SecureString | Yes, until the three below are set |
| `/agentic-barbershop/SQUARE_APPLICATION_ID` | String | With Square's free Appointments plan (below) |
| `/agentic-barbershop/SQUARE_APPLICATION_SECRET` | SecureString | With Square's free Appointments plan (below) |
| `/agentic-barbershop/SQUARE_REFRESH_TOKEN` | SecureString | With Square's free Appointments plan (below) |
| `/agentic-barbershop/SQUARE_LOCATION_ID` | String | Only if the Square account has several locations |
| `/agentic-barbershop/BUSINESS_NAME` | String | Recommended |
| `/agentic-barbershop/BUSINESS_TIMEZONE` | String | If not `America/Los_Angeles` |
| `/agentic-barbershop/ADMIN_PASSWORD_HASH` | SecureString | The owner's page at `/admin`: a salted scrypt hash of the password, made with `uv run python -m agent_service.admin_password` ([docs/AWS.md](../docs/AWS.md#admin-password)). Preferred over the next one |
| `/agentic-barbershop/ADMIN_PASSWORD` | SecureString | The same password in plain text (12+ characters); ignored once the hash is set, so delete it then |
| `/agentic-barbershop/SITE_URL` | String | The site's address (`https://example.com`), linked from texts |
| `/agentic-barbershop/TURNSTILE_SECRET_KEY` | SecureString | Optional: Cloudflare Turnstile's secret key, which turns on the bot check; pair it with the `VITE_TURNSTILE_SITE_KEY` deploy variable |
| `/agentic-barbershop/META_APP_ID` | String | Optional: the shop's Meta app, for connecting its Instagram from the admin page ([docs/INSTAGRAM.md](../docs/INSTAGRAM.md)) |
| `/agentic-barbershop/META_APP_SECRET` | SecureString | Optional: that app's secret |
| `/agentic-barbershop/INSTAGRAM_CONFIG_ID` | String | Optional: the app's Unified login configuration ID |
| `/agentic-barbershop/VERIFICATION_SECRET` | SecureString | Recommended: signs booking codes (`openssl rand -hex 32`) |
| `/agentic-barbershop/SQUARE_WEBHOOK_SIGNATURE_KEY` | SecureString | For cancellations made in the Square app (below) |

**Square's free Appointments plan.** It refuses bookings written with the personal access
token ("Merchant subscription does not support write operations"): that token has full
"seller-level" permissions, which need Appointments Plus. Bookings with "buyer-level"
permissions work on the free plan, so connect the app with exactly those, once:

1. Square Developer Console → your app → **Production** → **OAuth**: set the **Redirect URL**
   to `SITE_URL`, and keep the page open for the **Application ID** and **secret**.
2. In the codespace: `uv run --package agent-service python -m agent_service.square.authorize`.
   It prints a link: open it signed in to Square, click **Allow**, and paste back the
   address your site opens at. It saves the three parameters above.
3. Reload the functions (above). The app then trades the refresh token for a fresh access
   token whenever it starts, and the personal token is no longer used.

Buyer-level writes can move or cancel only bookings the app made; bookings made in the
Square app are changed there. The app still reads the whole calendar.

The app also asks for payment access, so the admin page can show who's paid and record
Venmo, Zelle or cash in Square. A connection made before it asked (December 2026) lacks
it: the schedule then says "Payments aren't showing". Run step 2 again and reload.

Texting adds its own (`SMS_ORIGINATION_IDENTITY`, `OWNER_MOBILE`, ...; [docs/TEXTING.md](../docs/TEXTING.md)).

**Square webhook.** So that cancellations made in the Square app also text the client and
the waitlist: Square Developer Dashboard → your app → **Production** → **Webhooks →
Subscriptions → Add subscription**: URL `SITE_URL` + `/api/square/webhook`, API version
the latest, event `booking.updated`. Save, copy its **Signature key** into
`SQUARE_WEBHOOK_SIGNATURE_KEY`, force a cold start, then **Send test event**: Square
shows a 200 response. A 403 means the URL in Square doesn't exactly match `SITE_URL` +
`/api/square/webhook` (the signature covers it) or the key is wrong. From then on every
cancellation, on the site, in chat or in Square, is announced from the webhook, once.

Optionally add the events `booking.created` and `catalog.version.updated` to the same
subscription: they clear what the API remembers of availability and the service list
sooner (see **Speed** below). Without them it refreshes within a minute and five minutes.

In a codespace that already has the sandbox token as a Codespaces secret, nothing needs
pasting:

```bash
aws ssm put-parameter --profile beta --type SecureString --overwrite \
  --name /agentic-barbershop/SQUARE_ACCESS_TOKEN --value "$SQUARE_ACCESS_TOKEN"
aws ssm put-parameter --profile beta --type String --overwrite \
  --name /agentic-barbershop/BUSINESS_NAME --value "Your Shop"
```

A changed parameter is picked up on the function's next cold start. A deploy with no code
changes doesn't restart it, so force one:

```bash
fn=$(aws lambda list-functions --profile beta \
  --query "Functions[?starts_with(FunctionName,'Shop-beta')].FunctionName" --output text)
aws lambda update-function-configuration --profile beta --function-name "$fn" \
  --description "settings reloaded $(date -u +%FT%TZ)" >/dev/null
```

## Speed

- **Warm ping.** A `KeepWarm` schedule pings the API function every five minutes, so most
  visitors find a server already loaded rather than waiting a few seconds for a cold
  start. Because the server stays loaded, a changed parameter still needs the forced
  restart above.
- **Remembered from Square.** Each server keeps the service list for five minutes and
  availability for a minute (`square/cache.py`); a booking made, moved or cancelled
  through the site clears it at once. Square still refuses a slot that's taken, so a
  stale minute can't double-book.
- **Where the time goes.** Every API response has a `Server-Timing` header, shown in the
  browser's developer tools (Network → a request → Timing): `square` is time waiting on
  Square (and how many calls), `app` is ours, and `cold` appears on the first request
  after a start. CloudWatch has the same per request: search the API's logs for `timing`.
- **Face tracking on clients' phones.** Each device that opens the camera sends how long
  face tracking took to set up: search the API's logs for `setup` (`tracking=worker` or
  `page`, `face=GPU` or `CPU`, how long the client waited, then each step). The models are
  uploaded under `models/<hash>/` with a year of caching, like the engine under `mediapipe/`.

## First deploy to beta (from a codespace)

After [docs/AWS.md](../docs/AWS.md) parts 1–5 (`aws sts get-caller-identity --profile beta`
works):

```bash
cd infra
npm ci
VITE_BUSINESS_NAME="Your Shop" npm run build         # Lambda bundle + web app (also the other VITE_BRAND_* settings)
npx cdk bootstrap -c stage=beta --profile beta       # once per account
# put the parameters above, then:
npx cdk deploy Shop-beta -c stage=beta --profile beta
```

Build before bootstrapping: every `cdk` command synthesizes the app, which needs both
bundles to exist.

The deploy prints `SiteUrl` (the web app) and `ApiUrl`. Open `SiteUrl`; the Book tab
should show the sandbox's services. `ApiUrl` + `/docs` is the API's interactive docs.

The live shop is `Shop-prod` (real Square) in the beta account; the same commands with
`prod` deploy it. Remove a `Shop-beta` there first (`npx cdk destroy Shop-beta -c stage=beta
--profile beta`): both read the same parameters.

## Pipeline

After the first deploy, merges ship through `.github/workflows/deploy.yml`: CI passes on
main, the run waits for your approval in GitHub, then deploys `Shop-prod` and smoke-tests
it. Once per account:

```bash
npx cdk deploy GithubDeploy -c stage=prod --profile beta
```

Then the GitHub `prod` environment (reviewers, branch and variables) as in
[docs/AWS.md](../docs/AWS.md) part 7.

## Your own domain

With a Route 53 hosted zone for the domain in the same account (docs/AWS.md part 6), add
two context values to `bootstrap` and `deploy`:

```bash
DOMAIN="-c domain=example.com -c hostedZoneId=Z0123456789ABC"   # Route 53 → Hosted zones
npx cdk bootstrap -c stage=prod $DOMAIN --profile beta    # once: also bootstraps us-east-1
npx cdk deploy Shop-prod -c stage=prod $DOMAIN --profile beta
```

The deploy also creates `ShopCertificate-<stage>` in us-east-1 (CloudFront only takes
certificates from there): a free certificate for the domain and `www.`, validated and
renewed through DNS records it adds to the zone. The first deploy waits a few minutes for
it to issue. Both names then point at the site, the API stays at `/api` on the same
address, `SiteUrl` becomes `https://example.com`, and the CloudFront address keeps
working. Set `SITE_URL` to match. Leave both values off to serve at the CloudFront
address only.

## Checks

```bash
npm run typecheck && npm test     # assertions on the synthesized templates
npm run build && npx cdk synth -c stage=beta --quiet
```

`npm run build:api` alone rebuilds the Lambda bundle (`infra/build/api`, prebuilt Linux
arm64 wheels, no Docker).
