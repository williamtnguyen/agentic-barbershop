# AWS setup

A one-time setup, step by step: accounts, sign-in, budget, Claude on Bedrock, your
domain, and how code reaches the shop. Parts 1–5 get Chat running in a codespace; parts
6–7 put the shop online.

## The shape

```
Your existing AWS account  ── management account: billing, budget, sign-in. Runs nothing.
└── beta account           ── the live shop for now: the Shop-prod stack, real Square,
                              deployed from main after CI passes and you approve
Codespace                  ── where changes are tried first, on the Square sandbox
```

The stack is named for the Square environment it uses (`prod` = production), not for the
account. A second account can take the live shop later; nothing in the code assumes which
account it is. One account holds one stack: both read the same `/agentic-barbershop/`
settings, so don't deploy `Shop-beta` beside `Shop-prod`.

Separate accounts are free, so a separate prod account is easy to add later. You sign
in once (IAM Identity Center) and pick the account. **No long-lived access keys anywhere**:
the codespace uses a browser sign-in, the pipeline uses GitHub's OIDC, and app secrets live
in SSM Parameter Store inside each account.

| Credential | Where it lives | How you get it |
|---|---|---|
| Your sign-in | Identity Center user (+ MFA) | Part 3 |
| Codespace → AWS | `~/.aws` in the codespace, short-lived | `aws configure sso` (part 5) |
| GitHub Actions → AWS | An IAM role trusted only for this repo's `prod` environment | Part 7 |
| App settings and secrets (Square, texting, ...) | SSM Parameter Store, SecureString, per account | Part 7 |

Use `us-west-2` for everything unless noted.

## 1. Secure the existing account

Sign in to the console as the root user (the account's email and password).

1. **MFA on root**: account menu (top right) → **Security credentials** → **Assign MFA
   device**. Use an authenticator app or passkey.
2. Same page, **Access keys**: delete any root access keys.
3. **Check for leftovers**: **Billing and Cost Management → Bills**, look at the last few
   months by service and region. Anything charging that you don't recognize (an old EC2
   instance, an Elastic IP, an S3 bucket), delete it.
4. **IAM → Users**: delete old IAM users and their access keys you no longer use.

An account created before AWS's July 2025 Free/Paid plan change is a normal
pay-as-you-go account; there's no plan to choose. (New sign-ups pick Free, which expires
after 6 months, or Paid. That was what "Paid plan" meant earlier.)

## 2. Organization, member accounts and budget

Still in the existing account:

1. **AWS Organizations → Create an organization** (all features). This account becomes the
   management account.
2. **Add an AWS account → Create an AWS account**, twice:

   | Account name | Email |
   |---|---|
   | `barbershop-beta` | `you+aws-beta@example.com` |
   | `barbershop-prod` | `you+aws-prod@example.com` |

   Each needs a unique email. Most providers deliver `name+anything@` to your normal inbox. Leave the
   IAM role name as the default. Billing for both rolls up to the management account's card.
   The prod account is optional for now, since the beta account runs the live shop (see
   [The shape](#the-shape)); skip it, or keep it for later.
3. **Budget**: **Billing and Cost Management → Budgets → Create budget → Use a template →
   Monthly cost budget**. Amount `10`, your email. It covers the whole organization and
   emails you at 85% and 100% of actual spend and when the forecast passes 100%. Budgets
   are free.
4. **Cost Anomaly Detection → Create monitor** (AWS services, email alerts). Free; catches
   a sudden spike before the monthly budget does.

## 3. Sign-in with IAM Identity Center

1. In the management account, switch the console region to **us-west-2**, open **IAM
   Identity Center → Enable**. (The region is fixed afterwards.)
2. **Users → Add user**: your name and email. Accept the invite email and set a password
   and MFA.
3. **Permission sets → Create → Predefined → AdministratorAccess**. Set session duration
   to 8 hours.
4. **AWS accounts**: select `barbershop-beta` and `barbershop-prod` → **Assign users or
   groups** → you → `AdministratorAccess`.
5. **Dashboard → AWS access portal URL** (`https://d-xxxxxxxxxx.awsapps.com/start`). Save
   it in your password manager. From now on sign in there, not as root.

Admin access is fine for a one-person shop. Narrower roles can come later.

## 4. Claude on Bedrock

The app uses **Claude Sonnet 4.6** (`global.anthropic.claude-sonnet-4-6`). Two things to
know about new accounts, which beta and prod are:

- **Every Claude quota starts at 0.** The first call fails with `ThrottlingException: Too
  many tokens per day`. Request the defaults (step 4 below). AWS answered in about a day.
- **AWS grants new accounts a reduced access tier.** It excludes higher-tier models: Claude
  Sonnet 5 and 5.5 return `not available for this account` even with quota. Sonnet 4.6
  works. More access comes with account history, or through an AWS account manager.

For **beta** (and **prod**, if you made it):

1. Access portal → the account → **AdministratorAccess** → console, region **us-west-2**.
2. **Amazon Bedrock → Model catalog → Claude Sonnet 4.6 → Open in playground**.
3. Fill in Anthropic's one-time use-case form when it appears (it subscribes the account to
   the model through AWS Marketplace; you'll get an email, and you pay only per token):
   - Company: the shop's name; website: the shop's site.
   - Intended users: **External**.
   - Use case: "Front desk assistant for a barbershop: answers client questions and books
     appointments by web chat and SMS."
4. **Service Quotas → Amazon Bedrock**, request an account-level increase to the AWS
   default for each (the form won't accept less):

   | Quota | Code | Value |
   |---|---|---|
   | Global cross-region model inference tokens per minute for Anthropic Claude Sonnet 4.6 | `L-7BEE40FB` | 6,000,000 |
   | Global cross-region model inference requests per minute for Anthropic Claude Sonnet 4.6 | `L-F6E116D7` | 10,000 |

   Each request opens a support case. Once both are approved, send a message in the
   playground; it should answer.

The Anthropic API (`MODEL_PROVIDER=anthropic` with an API key) works immediately and
offers newer models, if you need the app running before AWS replies.

## 5. Use it from the codespace

In the codespace terminal:

```bash
aws configure sso --use-device-code
```

| Prompt | Answer |
|---|---|
| SSO session name | `shop` |
| SSO start URL | the access portal URL from part 3 |
| SSO region | `us-west-2` |
| SSO registration scopes | press Enter (default) |
| *(approve the code in your browser)* | |
| Account | `barbershop-beta` |
| Role | `AdministratorAccess` |
| Default client Region | `us-west-2` |
| Default output format | `json` |
| Profile name | `beta` |

With a prod account, run it again and pick `barbershop-prod`, profile name `prod`; it reuses the `shop` session.

Check it, then point the app at beta:

```bash
aws sts get-caller-identity --profile beta     # shows the beta account ID
```

In `.env` (or as Codespaces secrets): `MODEL_PROVIDER=bedrock`, `AWS_PROFILE=beta`.
Restart `scripts/dev.sh`; the Chat tab now answers.

The sign-in lasts up to 8 hours. When it expires: `aws sso login --sso-session shop
--use-device-code`. A new codespace needs `aws configure sso` again (part 5 only).

The `beta` profile is the live shop's account: the codespace uses it for Bedrock (Chat and
scenarios) and for first deploys and settings. Code ships through the pipeline (part 7).

## 6. Domain and certificates

- **Certificates are free.** AWS Certificate Manager (ACM) issues and renews HTTPS
  certificates for CloudFront and API Gateway at no cost, including for a domain bought
  elsewhere. Importing a certificate is only for one you've already paid for; don't buy one.
- **The domain can stay anywhere.** Options, cheapest effort first:
  1. Buy or keep it at any registrar and point its **nameservers** at a Route 53 hosted
     zone ($0.50/month). CDK then creates the DNS records and validates certificates by
     itself. Recommended.
  2. Register it in Route 53 (about $15/year for `.com`) plus the same hosted zone. Same as
     option 1, with one fewer vendor.
  3. Keep DNS at your registrar and add the records by hand. Free, but every certificate
     and subdomain is a manual step.
- The site is served on the root domain and `www.`, with the API at `/api` on the same
  address. The hosted zone must be in the account the stack deploys to; the stack makes
  the certificate and records (`-c domain=… -c hostedZoneId=…`, see infra/README.md).

## 7. Deploying

**Pipeline** (`.github/workflows/deploy.yml`): GitHub Actions, free for this public repo.

```
PR ──► CI: lint, tests, web build, synth
merge to main ──► CI on main passes
   └─► Deploy waits for your approval (GitHub "prod" environment; tap Approve in the app)
        └─► build, cdk deploy Shop-prod (OIDC role, no stored keys) ──► smoke test
```

- **Smoke test**: the site, `/api/health` and the services list from Square must answer,
  or the run fails (the deploy itself stays; fix forward or revert).
- **Run workflow** (Actions → Deploy) redeploys main on demand, for example after changing
  a setting.
- **Rollback**: revert the PR on GitHub, then approve the deploy it starts.
- **Agent changes** are tried in the codespace first (`uv run pytest -m scenario`).

The first deploy is by hand, with exact commands in [infra/README.md](../infra/README.md).
One-time steps for the pipeline:

1. `cdk bootstrap` the account (`--profile beta`; with your domain flags, so us-east-1 is
   bootstrapped too).
2. Deploy the GitHub-access stack once: `npx cdk deploy GithubDeploy -c stage=prod
   --profile beta`. It creates GitHub's OIDC provider and the `github-deploy` role, which
   only this repo's `prod` environment can use.
   The repo is named in `infra/cdk.json` (`githubRepo`) as GitHub's OIDC token names it:
   repositories created after July 15, 2026 carry their owner and repository IDs
   (`owner@OWNER_ID/repo@REPO_ID`), so a fork or a repo recreated under the same name
   can't deploy. If the Deploy run fails with "Not authorized to perform
   sts:AssumeRoleWithWebIdentity", check that value.
3. GitHub → repo **Settings → Environments → New environment** `prod`:
   - **Required reviewers**: you. Without it, merges deploy with no approval.
   - **Deployment branches and tags**: selected branches, `main`.
   - **Environment variables**: `AWS_ACCOUNT_ID` (the beta account's 12 digits), `DOMAIN`
     and `HOSTED_ZONE_ID` (part 6), and the web app's `VITE_BUSINESS_NAME`,
     `VITE_BRAND_EMAIL` and any other `VITE_BRAND_*` ([DEVELOPING.md](DEVELOPING.md)), and
     `VITE_TURNSTILE_SITE_KEY` for the bot check (its secret key goes in Parameter Store).
     These are public on the site anyway, so they're variables, not secrets. The run
     masks them (`***`) in its logs, which anyone can read on a public repo, and sets no
     environment URL, so nothing ties the repo to the shop.
4. App settings and secrets go in the account's Parameter Store, never in GitHub:

   ```bash
   read -rs V && aws ssm put-parameter --profile beta --type SecureString --overwrite \
     --name /agentic-barbershop/SQUARE_ACCESS_TOKEN --value "$V"
   ```

   [infra/README.md](../infra/README.md) lists every parameter.
5. **Alert email** (optional but recommended): add an `ALERT_EMAIL` environment variable
   with your address. The next deploy subscribes it to the shop's alerts; AWS emails a
   confirmation link first, which you must click. The run masks it like the rest.

### Admin password

The owner's page at `/admin` checks a **salted, slow hash** of the password (scrypt, a new
random salt each time), never the password itself. A sign-in lasts **30 minutes** on that
device, and the shop's pull-down card shows the way back and the time left. Sign-in is
behind the bot check, and a wrong password waits a second.

To set or change it (in the Codespace, from `services/agent`; it asks twice and shows
nothing):

```bash
H=$(uv run python -m agent_service.admin_password) && aws ssm put-parameter --profile beta \
  --type SecureString --overwrite --name /agentic-barbershop/ADMIN_PASSWORD_HASH --value "$H"; unset H
```

Then restart the API so it reads the new setting:

```bash
FN=$(aws lambda list-functions --profile beta --query "Functions[?starts_with(FunctionName, 'Shop-prod-Api')].FunctionName" --output text)
aws lambda update-function-configuration --profile beta --function-name "$FN" --description "admin $(date +%s)" >/dev/null && echo restarted
```

Changing it signs every device out. Once the hash
works, delete the old plain one:
`aws ssm delete-parameter --profile beta --name /agentic-barbershop/ADMIN_PASSWORD`.

### Alerts and the AI pause

Every chat turn, reply suggestion and photo read is a paid model call. The app counts them
(CloudWatch metric `Shop/ModelCalls`), and two alarms watch the count:

| Alarm | Trips at | Does |
|---|---|---|
| `Shop-prod-ModelCallsPerHour` | 200 AI calls in an hour | Emails you and pauses AI features |
| `Shop-prod-ModelCallsPerDay` | 1,000 in a day | Same |
| `Shop-prod-ApiCrashes` | 5 crashes or timeouts in 5 minutes | Emails you |
| `Shop-prod-RemindersFailed` | A failed reminders run | Emails you |
| `Shop-prod-LeaderboardFailed` | A failed daily leaderboard run | Emails you |
| `Shop-prod-ReplyForwardingFailed` | A client's text not forwarded | Emails you |

Real use is a small fraction of those limits, so a tripped usage alarm almost always means
something is hammering the chat. **Paused** means the chat says it's paused and points to
the Book tab, reply suggestions go quiet and the photo read sends people to the hair
questions. Booking, the admin page and the owner's assistant keep working.

The pause stays until you lift it. Once you've looked (CloudWatch → Log groups → the API's
logs), turn AI back on:

```bash
aws ssm delete-parameter --profile beta --region us-west-2 --name /agentic-barbershop/AI_PAUSED
```

Then run the reload loop from [infra/README.md](../infra/README.md). To pause AI by hand,
put that parameter with the value `true` and reload. The limits are `MODEL_CALL_LIMITS` in
`infra/lib/shop-stack.ts`.

### Saved data and the leaderboard job

The stack makes one private, encrypted S3 bucket (`Data`, kept if the stack is deleted) for
small files the app keeps for itself: the owner's style photos, and the leaderboard and Shop
stats snapshot (`leaderboard/counts.json`): counts and short names, no bookings. A function
runs daily at about 3 AM Pacific and saves it: months that have settled are counted once and
kept, and the last couple of months are counted again each run, along with who's hidden. The
first run counts every booking since the Square location was made (a minute or so). The page
reads only the file, so the board and Shop stats are as of the last run; hiding or showing
yourself changes the file at once. Square stays the record: delete the file, or press
**Recount from Square** on the admin page, and it's rebuilt. Until the first run, the
leaderboard shows the last couple of months, read from Square, and Shop stats waits. When a
release changes what's saved, the first visit after it starts a rebuild, and the page shows
the older counts until it's done. Cuts the owner adds by hand (booked outside the app)
are the one thing Square doesn't have: they're kept beside the counts in
`leaderboard/added.json`, which a recount leaves alone, so don't delete that one. Style photos are JPEGs under `style-photos/`, which the
site serves at the same path, cached at the edge; that path is the only one that reaches the
bucket, and the list of which photos each style has is kept outside it
(`styles/photos.json`), beside the shop's edits to the style catalog (`styles/catalog.json`;
only what differs from the built-in catalog, so deleting it puts every style back as built).
Style videos are MP4 or MOV files beside their JPEG stills; the admin page sends them
straight to the bucket on 15-minute signed upload links (the bucket's CORS allows only
that PUT), since they're too big for the API. The Instagram connection (a system-user token from
connecting once on the admin page) lives at `instagram/token.json` ([INSTAGRAM.md](INSTAGRAM.md)). The API can write only those prefixes
and the leaderboard's added cuts.
Nothing to set up; the stack wires the bucket and the function into the app.
