# Twilio setup

For texting. Not needed yet: start once the privacy, terms and SMS opt-in pages are live
on the shop's domain, because US carriers reject registrations without them. Allow about a
week from then to approval; the texting PRs can be built and tested on a trial account
meanwhile.

## 1. Account and number

1. Sign up at <https://www.twilio.com/try-twilio> and verify your email and mobile.
2. A trial account can only text numbers you've verified, which is enough for development.
   Upgrade (add a payment method) before registering.
3. **Phone Numbers → Buy a number**: a local number with **SMS**. It costs about
   $1–1.50/month; the price is shown before you buy. This becomes the shop's texting
   number.

## 2. Register for business texting (A2P 10DLC)

US carriers require it for any app texting from a regular number. Pick the type:

| Type | Use it if | Limits |
|---|---|---|
| **Sole Proprietor** | No EIN (you file under your SSN) | One number; low volume, plenty for one barber |
| **Low-Volume Standard** | You have an EIN | More numbers and volume |

Steps (Twilio Console):

1. **Messaging → Regulatory Compliance → Onboarding**: create a profile and submit it.
2. **Brand**: register it. Twilio texts a code to your mobile; reply within 24 hours.
   Approval usually takes minutes.
3. **Messaging → Services → Create Messaging Service**, then add the number to its sender
   pool.
4. **Campaign** on that service:
   - Use case: customer care (booking and appointment messages).
   - Privacy policy and terms URLs: the pages on the shop's site.
   - Opt-in: clients text the shop first, or tick the SMS consent box on the booking page.
   - Opt-out: reply STOP; HELP for help.
   - Sample messages (2–5): the texting PR provides them, matching what the agent sends.
5. Campaign vetting is manual and can take up to 5 business days. If it's rejected, the
   reason is shown; fix that and resubmit.

Fees: a one-time brand fee and campaign vetting fee (shown in the Console when you
submit), the number's monthly fee, and per-message charges plus carrier fees.

## 3. Credentials

| Value | Where to find it | Where it goes |
|---|---|---|
| Account SID | Console home | Codespaces secret for dev; SSM Parameter Store in beta/prod |
| Auth token | Console home | Same. Also verifies that webhooks really come from Twilio |
| Messaging Service SID | Messaging → Services | Same |
| Test credentials | Console → Account → API keys & tokens → Test credentials | Beta integration tests (no real texts, no charges) |

Exact variable names land with the texting PR. Never commit any of them.

## 4. Point Twilio at the app (after deploy)

Messaging Service → **Integration → Send a webhook**: the API's `/sms` URL, beta first.
The texting PR gives the exact path.
