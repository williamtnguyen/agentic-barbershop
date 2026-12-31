# agentic-barbershop

An AI front desk and style consultant for an independent barbershop.

Clients text a number (or use the site) to book, reschedule, pay and get a haircut
consultation. The agents talk like a person, loop the barber in when something is
unusual, and keep Square as the single source of truth for bookings and payments.

## Architecture

```mermaid
flowchart LR
  client["Clients<br/>React site · on-device face mesh"]:::people
  barber["Barber<br/>admin page"]:::people
  phone["Text messages<br/>toll-free number"]:::people

  cdn["CloudFront<br/>site from S3"]:::aws
  api["Agent service<br/>FastAPI on Lambda"]:::service
  frontdesk["Front desk agent<br/>Strands"]:::agent
  owner["Owner assistant<br/>Strands"]:::agent
  consult["Consultation<br/>face match + hair read"]:::agent
  claude["Claude on Bedrock"]:::aws

  square[("Square<br/>bookings, clients, services")]:::data
  params[("Parameter Store<br/>settings, secrets")]:::aws
  sms["End User Messaging SMS"]:::aws
  workers["Texts, reminders, leaderboard<br/>Lambda, SNS, EventBridge"]:::service
  saved[("Saved counts, style photos<br/>private S3")]:::aws
  gha["GitHub Actions<br/>CI, approve, CDK deploy"]:::aws

  memory[("Client memory")]:::data
  lock["Smart lock<br/>door codes"]:::device

  client --> cdn
  barber --> cdn
  cdn -->|/api| api
  cdn -->|/style-photos| saved
  api --> frontdesk
  api --> owner
  api --> consult
  frontdesk --> claude
  owner --> claude
  consult --> claude
  api <--> square
  square -.->|booking webhook| api
  api --> params
  api --> sms
  sms --> phone
  phone -->|replies| workers
  workers --> sms
  workers <--> square
  workers --> saved
  api --> saved
  gha -.->|OIDC, no keys| api
  frontdesk -.-> memory
  api -.-> lock

  classDef people fill:#EEEDFE,stroke:#534AB7,color:#26215C
  classDef service fill:#E6F1FB,stroke:#185FA5,color:#042C53
  classDef agent fill:#E1F5EE,stroke:#0F6E56,color:#04342C
  classDef data fill:#FAECE7,stroke:#993C1D,color:#4A1B0C
  classDef aws fill:#FFF4E5,stroke:#B26A00,color:#4A2C00
  classDef device fill:#FBEAF0,stroke:#993556,color:#4B1528
  classDef planned stroke-dasharray:6 4
  class memory,lock planned
```

Purple: people and how they reach us. Blue: our code. Green: agents. Amber: AWS services.
Red: data and Square. Pink: devices. Dashed borders are planned; solid are built. As pieces ship, remove them from the
`class ... planned` line.

How a text flows: a client texts the shop's number in AWS End User Messaging, which
publishes it to an SNS topic; a small function forwards it to the barber's phone (later,
the front desk agent will answer). The shop's own texts (confirmations, reminders) go out
from the same number, only to clients who opted in. Square's client texts are turned off.

## Repo layout

| Path | What | Status |
|---|---|---|
| `services/agent/` | Python service: FastAPI app, Strands agents, Square integration, texting | skeleton |
| `apps/web/` | React web app (Vite + TypeScript + Tailwind + shadcn/ui): Book, Chat and Consultation tabs; owner page at `/admin` | built |
| `infra/` | AWS CDK (TypeScript): API on Lambda, web app on S3 + CloudFront; the live shop is `Shop-prod` in the beta account. See [infra/README.md](infra/README.md) | deployable |

## Stack

- **Python 3.13** for the agent service: agents ([Strands](https://strandsagents.com)), Square SDK, MediaPipe.
- **TypeScript** for the web app (React + Vite + Tailwind), in-browser MediaPipe and AWS CDK.
- **FastAPI** in front of the agents: async (agents mostly wait on Bedrock and Square), Pydantic models, streaming responses for web chat.
- **uv** for Python packaging, **ruff** for lint/format, **pytest** for tests.

## Roadmap

Each line is roughly one small PR.

**Built**
- [x] Repo skeleton, CI, health endpoint
- [x] Square client: services, availability, booking (timezone-correct), customers by phone
- [x] One client per phone number: profiles Square's own booking page made for other emails count as the same client (bookings, unpaid cuts, text consent); new bookings go on one main profile, and the admin page lists them for merging in Square
- [x] Front desk agent v0 with Square tools, local chat CLI
- [x] `/chat` endpoint with per-conversation memory (in process for now)
- [x] Scenario tests: scripted conversations against a real model
- [x] AWS profile support for local Bedrock calls, run-locally guide
- [x] Web app (React): chat with the front desk, runs locally and builds for production
- [x] Codespaces dev environment and one-command local start
- [x] Booking calendar: pick a service, day and time without chatting
- [x] Soonest opening on the Book tab: next time and how many still fit this week, per service, with one-tap booking
- [x] Services listed priciest first, so the full cut leads and the soonest opening is for it; dark mode is a warm charcoal (ember) rather than black
- [x] Reschedule and cancel by chat or on the web, with a booking reference
- [x] Reply suggestions: tappable next replies after every answer, from a separate background call; never personal details, and some open the consult or the booking calendar
- [x] Admin sign-in hardened: a salted scrypt hash of the password, 30-minute sessions kept on the device, the bot check on sign-in; the name links back to the shop, and the shop's pull-down card shows the owner the way back, the time left and signing out
- [x] Light or dark (light unless chosen), picked on the pull-down shop card and kept on the device

**Deploy**
- [x] Infra: Lambda + HTTP API + Parameter Store + S3/CloudFront (CDK), beta and prod accounts
- [x] Deploy pipeline: merge → CI → approve in GitHub → deploy → smoke test (GitHub Actions, keyless)
- [x] Stateless chat: the browser sends the recent turns with each message, so any server (or Lambda) can answer; no database
- [x] Faster booking: a warm ping every five minutes keeps a server loaded; each server remembers Square's service list (5 min) and availability (1 min, cleared by any booking change); the AI library loads only for chat; every response's Server-Timing header splits Square's time from ours
- [x] Square webhook endpoint with signature verification
- [x] Bot check (Cloudflare Turnstile, invisible for most people) before chat, reply suggestions, photo reads, booking, booking codes and the waitlist; a signed 30-minute pass, nothing stored; off until its keys are set
- [x] Spending guardrails: AI calls counted as a CloudWatch metric; past 200 an hour or 1,000 a day, chat, suggestions and photo reads pause on their own (booking keeps working) and the owner gets an email; emails too when the API crashes or reminders or reply forwarding fail

**Texting**
- [x] Privacy policy and terms pages (`/privacy.html`, `/terms.html`); text opt-in on the booking form, recorded on the client's Square profile
- [x] Texting on AWS End User Messaging: sender, replies forwarded to the barber, setup guide ([docs/TEXTING.md](docs/TEXTING.md)); the number is requested and registered by hand
- [x] Appointment texts to clients who opted in: confirmations when booked, moved or cancelled, and day-before reminders read from Square
- [x] A texted one-time code confirms the number before an online booking (while texting is on); at most 2 upcoming bookings per number
- [x] Text consent and the booking code in chat, with the same 2-booking limit
- [x] Chat cards: services, open times (tap to pick) and booking confirmations shown from Square's data under the reply
- [x] Paid or not on the admin page: mark Venmo, Zelle or cash paid (recorded in Square at no fee; cards from the Square app count by themselves), and a payment reminder text the day after to clients who haven't paid
- [x] Unpaid limit: a client can owe for up to 2 cuts and still book online, with a heads-up; a 3rd unpaid cut stops online booking until they pay
- [ ] Custom-time requests at 1.5×
- [ ] Barber approval and takeover by text
- [x] Waitlist for full days: join on the booking page or in chat with the texted code; one text when a spot opens there, first to book gets it; stored on the client's Square profile
- [x] Square booking webhook: cancellations made in the Square app text the client and the waitlist
- [ ] Rebooking nudges; texts for moves made in the Square app
- [ ] Running-late check-ins: confirm timing with the barber mid-cut, warn the next client

**Visits**
- [x] Visits tab: sign in with phone number and the reference of a cut from the past year, or a sign-in link the owner copies from the admin schedule (30 days on the device); next appointments with change or cancel, the past year of cuts with your notes and paid or not, Book this again
- [x] Leaderboard: most visits, longest client and months in a row since the shop opened; counted once a day into a saved snapshot the page reads; every client as first name and last initial unless they hide themselves (or the owner hides them from the admin page); signed in, your own spot
- [x] Leaderboard as its own tab, each board drawn: a podium and bars for most visits, and the biggest climbers over the last 12 months, a line from each first visit for longest client, a pip per month for streaks
- [x] Shop stats beside the Leaderboard (which the Visits tab opens on), with no names: cuts and hours in the chair since the first, the next milestone, a dot for every cut by year, a square per week for the last 12 months, and the busiest months
- [x] Style photos: the owner adds photos of the shop's own cuts (only with the client's OK) from the admin page, and they show on the consult's picks of that cut
- [x] A short default list of 14 styles (the rest are off, to turn on or start a new style from), including a warrior cut, natural curls and 360 waves
- [x] The shop's own style catalog, edited from the admin page: turn styles on or off (the consult picks only from those on), change their names, "Ask for" and barber notes and how they shape the face, or add new ones starting from the closest built-in style, matched to faces the same way
- [ ] Texted code to sign in, once texting is on

**Admin and door access**
- [x] Admin page (`/admin`): owner sign-in, day schedule, booking assistant that books, moves and cancels for clients
- [x] Cuts booked outside the app (by text or in person): the owner adds them per client from the admin page; they count on the leaderboard and in the shop's numbers, spread over the months since the client's first booking in step with how busy the shop was (not on streaks)
- [ ] Approvals and takeover from the admin page
- [ ] Smart lock: a door code per booking sent by text, unlock from the admin area

**Consultation**
- [x] Face analysis: live face guide in the browser, per-region face profile and hairline from measurements only
- [x] Style catalog (base cuts + side treatments) and researched, cited styling principles ([docs/consult/PRINCIPLES.md](docs/consult/PRINCIPLES.md)); scoring
- [x] Which face shapes each style suits ([docs/consult/STYLE_FIT.md](docs/consult/STYLE_FIT.md)), generated from the same rules as the picks; the sides count at half the top's weight, and bold styles wait until the client asks for one (at most one as the fifth-pick bold option otherwise)
- [x] Style picks in the Consult tab: quick hair questions, top pick with what to ask for and barber notes, Book this carries the notes into the booking
- [x] Photo hair read: one photo at the end of the scan, Claude reads hair type, thickness, current length and beard to pre-fill the questions; picks say whether they can be cut today
- [x] Three steps with a step bar: Scan, Your face (the scan and what it measured), Styles; tap any step reached or use the back button, and answers are kept
- [x] Build your cut: the consult's picks are bases to choose from photo cards, each with one line on why it suits the face; the client then builds it (sides, how high the fade or taper starts, the back, top length, beard), with our pick for their face marked, and books it with the full spec in the note
- [x] Compact consult and booking: slimmer buttons and chips (still 44px to tap on phones), tighter service rows, the face scan with each ratio on the picture and what it means beside it, style cards split words left and picture right (the picked card plays its video; a tile with the cut's initials until there's a photo), and the camera stays behind a spinner until face and hair tracking are set up, so it no longer freezes in view
- [x] Style tiles and a close-up viewer: two and a half picture tiles show across (the cut's name on its photo; the top pick marked), and the builder's row of the shop's photos and videos opens them up close, zoomed to about 80% of the screen over the dimmed page, swiped through like a post and closed with a swipe down or a tap outside, with sound on videos at a tap
- [x] The back follows the sides: a fade goes all the way round, so its back isn't asked (a burst fade leaves it longer); a taper can take the back with it, stop at the sides with the back grown out, or block it; an undercut's back is tapered or blocked. Changing the sides keeps the back if it still fits, and the note and what to tell the barber say it
- [x] Style videos and Instagram: the owner adds photos or short videos from the phone's camera roll (videos go straight to storage), or copies posts from the shop's Instagram, connected once from the admin page ([docs/INSTAGRAM.md](docs/INSTAGRAM.md)); videos play muted on a loop on the consult's picks
- [x] Styles editor: find a style by name, open one on its own (photos first, then details) with the list out of the way, and delete any style; a deleted built-in one can be brought back
- [x] Reorder a style's photos: hold and drag them (or use the grip and arrow keys); the consult shows them in that order, first one first
- [x] Admin schedule opens on a list: the next 30 days and the last 30, 60 or 90, with who's paid, totals for the month, and a not-paid filter; a booking opens to call, see the note or mark it paid
- [x] Booking changes and loading: a moved or cancelled booking ends on the same kind of screen as a new one (the service, the old time crossed out, the new time, the reference), and anything loading says what it's doing next to a spinner, over placeholders dark enough to see in light mode
- [x] Face scan labels off the face: the photo takes the left of the scan picture and each ratio stands in a strip on the right, pointing to what it measures, moved apart where two would overlap
- [x] Full forehead on the scan: the mesh stops partway up the forehead, so the drawing lifts the top of the face outline to the hairline (when found) or a typical forehead height; the measurements don't change
- [x] Consult polish: the scan photo fades into the page with the ratios on the page's own colour; photos up close show the shop, the cut and which photo it is over the blurred page, with space between them and a quick zoom in and out; the Consult and Visits tabs load in the background so the first screen loads less
- [x] Consult step bar: the step you're on is a filled pill, steps you can go back (or forward) to are green with a check, steps not reached yet are faint
- [x] Light/dark switch: the knob covers the track's icon under it, so it shows one clean sun or moon (no doubled or greyed icon)
- [x] Camera that never freezes: face tracking sets up and runs in a background worker (the page only copies camera frames and draws), with the page's own thread as the fallback; it sets up as soon as the Consult tab opens, so Start camera usually finds it ready, and the picture shows as soon as the camera does; the hair model loads after the face so tracking starts sooner; the models come from our own site, cached for good; switching away mid-scan turns the camera off, and closing the page frees the worker and the graphics chip; each device's setup times go to the logs
- [x] Consult results arrive in sequence, like the explainer video: the scan's lines draw on one by one as their ratios count up, then the closest shapes' bars fill; the styles step says what the face asks for ("Height on top", "Close sides") and each pick shows how well it suits (Great match, 98%) with a bar that fills, the bold option marked; once per scan, a tap skips to the end, and none of it moves when motion is turned down
- [x] Up-close photos no taller than an Instagram portrait (4:5): a taller phone photo or video from the camera roll is cropped to it, keeping the middle
- [x] Gallery ring shows every style up to a dozen at once (it was six), on a bigger, flatter ring so neighbours keep their room; past twelve, the rest come round from the back in turn. Only the front card plays its video (no play button on the others), and a video the phone won't play (Low Power Mode) shows its still for as long as a photo would
- [x] Gallery as a wide loop that runs off the screen's sides, the front style standing out (the others smaller and in shade); lighter to turn, with each style holding the front like a notch: a short drag springs back, past halfway or a flick moves on, a hard flick runs through up to four, and a tick where the phone can
- [x] Gallery scrolls as one page: the loop shrinks as you scroll, down to a strip pinned under the tabs that can still be swiped, so the style's facts get the screen; a grip under the loop shrinks it or grows it back with a tap
- [x] Gallery's loop snaps shrunk or full, never in between, and shrinks only as far as the style's facts need to show in full (a little on tall phones, more on small ones), still running off both sides; no more sideways scrolling
- [x] On a computer, the mouse shows a hand over anything that can be clicked (buttons, tabs, choices, links), and a not-allowed sign over what's switched off
- [x] Admin Manage tab: the leaderboard and client tools (cuts booked outside the app, now for clients who never booked through the app too, by name and number; hiding someone; the recount; duplicate profiles) and whether the Instagram connection still works; the assistant is the last tab
- [x] Style sketches: a style with a pencil sketch shows it first, then the shop's photos, fading slowly from one to the next on its card; the owner's own styles (a 70/30 or 60/40 split, curtains) are matched by name. Brush back, mod, quiff, curtains, Edgar, pompadour, warrior cut, wolf cut, side part (and comb over), buzz cut, natural curls, modern mullet, two-block, textured fringe (also crop and French crop) and 70/30 split (also 60/40) so far
- [x] Gallery tab (after Consultation, /gallery): a roundabout of every style with a sketch or photos to show, sized to fill the screen, with shadows and a reflection; it turns on a spring, one style a swipe (two at most for a hard flick), or by tapping a side card or a name; the card in front plays its sketch then the shop's photos and videos (muted, with story bars; still for reduced motion or data saver), with "See all cuts" and "Book"; the cards can't be saved, dragged or focused; each style's page has all its photos and videos, up close on a tap
- [x] Gallery facts: the roundabout stays put at the top while the style in front's facts scroll under it, with Photos and Book first, under its name: what to ask for, the face shapes it suits (the consult's own ratings, [docs/consult/STYLE_FIT.md](docs/consult/STYLE_FIT.md)), the hair it holds in, the length it needs on top, whether it needs thick hair and weeks between cuts; a nudge to scan for personal ratings opens the consult. Photos opens the style's photos and videos, and Back returns to the same style
- [x] Gallery for you: once the client has scanned (kept in memory while the tab is open, never stored), each style is rated for their own face and hair: great, good, okay or not ideal for them, with why, a heads-up (hair too fine, a hairline it shows, hair that won't hold it), their face shape and hair marked, and how long to grow the top first
- [x] Payments API for the owner's assistant ([docs/PAYMENTS_API.md](docs/PAYMENTS_API.md)): list unpaid appointments (no phone or email), mark one paid with its Venmo, Zelle, Apple Cash or cash transaction (a repeat changes nothing; one transaction pays one appointment unless allowed) and undo a mark; its own key, made and revoked on the admin page (only the hash kept), rate limited, every change logged, no client messages
- [ ] Front desk hands style questions to the consult ("what cut suits me?" over chat or text)
- [ ] Client profile memory; feedback after the cut ("clients with a similar face loved this")

**Later:** payments ledger and reminders, dashboard, try-on images, full site and portfolio

## Develop in Codespaces

No local setup: everything runs in a cloud Linux machine and opens in your browser.

Full step-by-step, what's testable at each stage and where keys go: [docs/DEVELOPING.md](docs/DEVELOPING.md). AWS accounts and
sign-in: [docs/AWS.md](docs/AWS.md). Texting: [docs/TEXTING.md](docs/TEXTING.md). Payments API:
[docs/PAYMENTS_API.md](docs/PAYMENTS_API.md).

1. On GitHub: **Code → Codespaces → Create codespace on main**. The first start installs
   everything (a few minutes).
2. In the terminal: `scripts/dev.sh`. It starts the API and the web app; the web app opens in
   a new tab (or use the **Ports** tab, "Web app").
3. It uses the practice shop (`SQUARE_MODE=fake`), so no Square account is needed. Chat replies
   need model access: run `aws configure sso` and set `AWS_PROFILE` in `.env`, or set
   `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`.

Codespaces stop after 30 idle minutes. The free plan covers about 60 hours a month on the
default 2-core machine.

## Run it locally

Talk to the front desk with Claude on Bedrock and a fake shop (no Square account needed).

1. **Install** [uv](https://docs.astral.sh/uv/), Node 22 and the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), then `uv sync --all-packages` and `npm ci` in `apps/web`.
2. **AWS access** (one time):
   - An AWS account with a payment method on file.
   - Sign-in set up as in [docs/AWS.md](docs/AWS.md) and `aws configure sso` on your
     machine (gives you a named profile).
   - In the Bedrock console, open **Model catalog → Claude Sonnet 4.6 → Open in playground**,
     fill in the one-time use-case form and send a message. That turns the model on for the account; it can take up to 15
     minutes, during which calls may return `AccessDeniedException`.
3. **Configure:** `cp .env.example .env`, keep `SQUARE_MODE=fake`, set `AWS_PROFILE` to your
   profile name (and `AWS_REGION` if not `us-west-2`).
4. **Run** `scripts/dev.sh` and open <http://localhost:5173> (web app). Or chat in the
   terminal: `uv run --package agent-service python -m agent_service.chat --phone 4085550123`.
5. **Check it:** `uv run pytest -m scenario -v` runs 10 scripted conversations against Claude.

No AWS yet? Set `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` instead.

## Development

```bash
uv sync                      # install workspace + dev tools
uv run ruff check .          # lint
uv run ruff format .         # format
uv run pytest                # tests (no model calls)
uv run pytest -m scenario -v # conversations with a real model (needs model access)
uv run --package agent-service uvicorn agent_service.app:app --reload   # run the service
```

Copy `.env.example` to `.env` for local secrets. Never commit `.env`.

Chat with the front desk agent in your terminal. `SQUARE_MODE=fake` uses an in-memory
shop (sample services, Thursday and Saturday hours), so it only needs model access:

```bash
uv run --package agent-service python -m agent_service.chat --phone 4085550123
```

Or over HTTP, the way texting and the website will use it. Start the service, then send
messages; reuse the returned `conversation_id` to continue a conversation:

```bash
uv run --package agent-service uvicorn agent_service.app:app --reload
curl -s localhost:8000/chat -H 'content-type: application/json' \
  -d '{"message": "any openings saturday?", "phone": "4085550123"}'
```

Read-only check against your Square account (lists services and the next open slots):

```bash
uv run --package agent-service python -m agent_service.square.smoke
```

### Web app

The client-facing app in `apps/web/` (React, Vite, TypeScript, Tailwind, shadcn/ui components in `src/components/ui`). It has two tabs: **Book** (service, day, time, details) and **Chat** (the front desk agent). Booking works without model access. It talks to the
agent service through `/api`, which the dev server forwards to `localhost:8000`.

```bash
scripts/dev.sh      # API + web app together; open localhost:5173
cd apps/web
npm test            # UI tests
npm run build       # production build in apps/web/dist (static files)
```

In production the built files are served as a static site, with `/api` routed to the agent
service (set up with the AWS infrastructure). Settings live in `apps/web/.env.example`.
