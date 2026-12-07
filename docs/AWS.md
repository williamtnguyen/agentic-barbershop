# AWS setup

A one-time setup, step by step: accounts, sign-in, budget, Claude on Bedrock, and how
code will reach `beta` and `prod`. Parts 1–5 work today and get Chat running in a
codespace. Parts 6–7 describe the deploy pipeline, which lands with the infra PR.

## The shape

```
Your existing AWS account  ── management account: billing, budget, sign-in. Runs nothing.
├── beta account           ── pre-prod: Square sandbox, deployed on every merge to main
└── prod account           ── real shop: deployed after beta's tests pass and you approve
```

Separate accounts are free and keep beta from ever touching prod data or limits. You sign
in once (IAM Identity Center) and pick the account. **No long-lived access keys anywhere**:
the codespace uses a browser sign-in, the pipeline uses GitHub's OIDC, and app secrets live
in SSM Parameter Store inside each account.

| Credential | Where it lives | How you get it |
|---|---|---|
| Your sign-in | Identity Center user (+ MFA) | Part 3 |
| Codespace → AWS | `~/.aws` in the codespace, short-lived | `aws configure sso` (part 5) |
| GitHub Actions → AWS | An IAM role trusted only for this repo's `beta`/`prod` environments | Part 7 |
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

For **beta**, then again for **prod**:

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

Run it again and pick `barbershop-prod`, profile name `prod`; it reuses the `shop` session.

Check it, then point the app at beta:

```bash
aws sts get-caller-identity --profile beta     # shows the beta account ID
```

In `.env` (or as Codespaces secrets): `MODEL_PROVIDER=bedrock`, `AWS_PROFILE=beta`.
Restart `scripts/dev.sh`; the Chat tab now answers.

The sign-in lasts up to 8 hours. When it expires: `aws sso login --sso-session shop
--use-device-code`. A new codespace needs `aws configure sso` again (part 5 only).

Develop against `beta`. Use `prod` only for deliberate checks; the pipeline deploys there.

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

**Pipeline**: GitHub Actions, not CodePipeline. It's free for this public repo, the CI
already runs there, and approvals use GitHub environments.

```
PR opened ──► CI: lint, unit tests, web build (today)
merge to main
   └─► deploy to beta (cdk deploy, OIDC role in beta)
        └─► integration tests against beta's URLs
             └─► wait for your approval (GitHub "prod" environment)
                  └─► deploy to prod ──► smoke test prod
```

- **Integration tests** call the deployed beta: health, services and open times from the
  Square sandbox, one chat turn through Bedrock, and the web app loading. A failure stops
  the pipeline before prod.
- **Beta** uses the Square sandbox (and an SMS simulator number, which can't text real phones; [TEXTING.md](TEXTING.md)).
  **Prod** uses the real Square account.
- **Rollback**: revert the PR; the pipeline redeploys.
- **Cost**: idle beta is cents a month (Lambda and S3 charge for use,
  plus $0.50 per hosted zone). Prod is the same plus Bedrock per conversation.

The pipeline lands in its own PR. The first deploy is by hand, with exact commands in
[infra/README.md](../infra/README.md). One-time steps:

1. `cdk bootstrap` each account (`--profile beta`, `--profile prod`).
2. Deploy the small GitHub-access stack to each account by hand. It creates GitHub's OIDC
   provider and a deploy role that only this repo's `beta` or `prod` environment can use.
3. GitHub → repo **Settings → Environments**: create `beta`, and `prod` with **Required
   reviewers** = you and **Deployment branches** = `main`.
4. Put app secrets into each account's Parameter Store:

   ```bash
   aws ssm put-parameter --profile beta --type SecureString \
     --name /agentic-barbershop/square-access-token --value '...'
   ```

   Type the value in the terminal; never paste it into a file in the repo.
