# Texting setup (AWS End User Messaging SMS)

The shop texts clients from its own number in AWS: confirmations, reminders and replies.
Square stays the source of truth for bookings and payments, but Square's own client texts
are turned off, so clients hear from one number only.

What's built so far:

- **Opt-in** on the booking form, recorded as "Text consent" on the client's Square profile.
  Only clients who agreed get appointment texts.
- **Replies**: a text to the shop number is forwarded to the owner's phone, with the
  client's name when they're a Square client. STOP, HELP and START are answered by AWS,
  which also keeps the opt-out list.
- **Confirmations** when a booking is made, moved or cancelled, however it happens (the
  booking page, the chat, the owner's assistant), sent once Square has accepted it.
- **A one-time code to confirm the number** before any online booking, so nobody books with a
  number that isn't theirs. It's a single text the client asks for by booking, separate from
  the opt-in. Each number can hold at most 2 upcoming bookings.
- **Reminders** the day before, at `REMINDER_HOUR` shop time (10 AM by default), read from
  Square's bookings at that moment, so cancelled or moved ones are skipped.
- **Payment reminders** the day after, at the same hour, once `PAYMENT_HANDLES` is set: a
  client whose appointment isn't paid in Square gets one text saying how to pay. The owner
  marks Venmo, Zelle or cash payments paid on the admin page, which records them in Square
  (no fee); a card tapped in the Square app with the client attached counts by itself. If
  Square's payments can't be read, nobody is reminded.
- **A waitlist for full days**: on the booking page or in chat, a client confirms their number
  with the same one-time code and picks a full day in the next 3 weeks (`WAITLIST_DAYS`). A full day is an open
  day whose times have all been booked; days blocked off in Square never show. If a booking on that
  day is cancelled or moved (on the site, in chat or by the owner's assistant), everyone
  waiting on it gets one text; the first to book gets it. It's stored as "Waitlist day" on
  the client's Square profile and cleared when they book that day.
- **Cancellations made in the Square app** (once the webhook is set up, infra/README.md): Square
  tells the app, which texts the client (with text consent) and the day's waitlist, the
  same as a cancellation on the site. Moves made in the Square app don't text yet.
- **US numbers only**: toll-free numbers can text abroad, and international routes are where
  SMS fraud runs up bills, so the app only texts +1 numbers. A non-US number gets "We can
  only text US mobile numbers" instead of a code. The monthly spend limit (part 2) caps
  the rest.
- Next: custom-time requests.

Cost at a small shop's volume (about 120 texts a month): around $3 a month, mostly the
number's $2 lease. Registration has no fee on AWS's pricing page.

## 1. Beta: a simulator number

Beta can't text real phones, which is what we want. A simulator number sends to AWS's
test numbers only, so the whole flow can be checked without a registration.

1. Sign in to the **beta** account, region us-west-2, and open **AWS End User Messaging SMS**.
2. Request a **simulator** phone number for the United States (the console has a
   "Test SMS sending with SMS simulator" shortcut that links to it).
3. Add Parameter Store settings (part 4 below): `SMS_ORIGINATION_IDENTITY` = the simulator
   number's ID, and `OWNER_MOBILE` = `+14254147755` (AWS's "success" test number).

## 2. Prod: request and register a toll-free number

Do this early: a third party reviews the registration and it can take a while.

**Before you start**

- The site is live at your own domain, so `https://<domain>/privacy.html` and
  `https://<domain>/terms.html` load.
- An email address at that domain (set it as `VITE_BRAND_EMAIL`, which the pages show).
  The registration's contact email has to match the company's domain.
- Your legal business name and address.

**Steps** (prod account, us-west-2; console names can shift a little)

1. In AWS End User Messaging SMS, request a phone number: country **United States**,
   type **Toll-free**, capability **SMS**, message type **Transactional**.
2. Open **Registrations** and register that number (US toll-free registration). Use the
   wording below for the use case, opt-in and samples.
3. Screenshot the booking form's "Text me updates and reminders · optional" checkbox (book a time on
   the site to reach it) and attach it as the opt-in image.
4. Submit. While it's reviewed, request **production access** for SMS (the account starts
   in a sandbox that only texts verified numbers, with a $1 monthly spend limit). Ask for a
   monthly limit like $10.

**Registration wording** (replace `<Shop>`, `<domain>` and `<email>`)

- *Use case*: appointment notifications for a barbershop, plus one-time codes. Booking
  online texts the client a one-time code to confirm their number (user-initiated, one
  message). Clients who also opt in get a confirmation, a reminder the day before, replies
  to their texts, answers to requests (such as a custom time), and one payment reminder the
  day after if the appointment isn't marked paid. Clients who join a full day's waitlist (also confirmed
  with a one-time code) get one text if a spot opens that day. No marketing.
- *Monthly volume*: under 1,000 messages.
- *Opt-in workflow*: on the booking page at https://<domain>, the client enters their
  mobile number and can tick an unticked, optional checkbox, "Text me updates and
  reminders", with: "Your confirmation, any changes, a reminder the day before and, if
  unpaid, a payment reminder after, from <Shop>. About 2–6 texts per booking. Msg & data rates may apply. Reply STOP to opt out,
  HELP for help." followed by links to the Terms
  (https://<domain>/terms.html) and Privacy policy (https://<domain>/privacy.html).
  Booking doesn't require it. The time of consent is recorded on the client's profile.
  Separately, the phone field says "We'll text a 6-digit code to this number. You'll enter
  it below to confirm your booking." That code is the only text sent without the box. In
  chat, the assistant asks the same optional question with the same disclosure. The
  waitlist form under the calendar shows "One text from <Shop> if a spot opens on <day>.
  Msg & data rates may apply. Reply STOP to opt out." and needs the same code.
- *Sample messages*:
  - `<Shop>: 482913 is your code to confirm your booking. It expires in 10 minutes.`
  - `<Shop>: You're booked for Sun, Dec 6 at 2:00 PM (Clipper Cut). Ref #7KQ2XD. Reply STOP to opt out.`
  - `<Shop>: Reminder, your Clipper Cut is tomorrow at 2:00 PM. Need to change it? <domain>`
  - `<Shop>: Thanks for coming in yesterday! If you haven't paid for your Clipper Cut ($30.00) yet, you can send it by Venmo @<handle> or Zelle <number>. Ref #7KQ2XD. Already paid? Thank you, ignore this.`
  - `<Shop>: A spot just opened on Sun, Dec 13 at 2:00 PM. First to book gets it. Book it: https://<domain> Reply STOP to opt out.`
  - `<Shop>: Your custom time request for Sun, Dec 6 at 7:30 PM is approved. See you then!`
- *Privacy policy URL*: https://<domain>/privacy.html. *Terms URL*: https://<domain>/terms.html.
- *Help message*: `<Shop>: appointment texts. Help: <email>. Reply STOP to opt out.`

## 3. Prod: once the number is approved

1. On the number, turn on **two-way SMS**: destination **Amazon SNS**, existing topic, the
   stack's `InboundTextsTopic` output, and **use SNS topic policies** (the stack already
   lets AWS publish to it).
2. Set the HELP keyword response to the help message above. Leave STOP as is.
3. Add the Parameter Store settings below.
4. Text the shop number from another phone: it should arrive on yours as
   "Text from (408) 555-0123: …".

## 4. Settings

In Parameter Store under `/agentic-barbershop` in each account (String is fine; none are
secret), like the other settings in [AWS.md](AWS.md):

| Setting | What |
|---|---|
| `SMS_ORIGINATION_IDENTITY` | The shop number's ID or ARN (End User Messaging → Phone numbers). Empty keeps texting off |
| `OWNER_MOBILE` | Your own phone. Client replies are forwarded here |
| `SMS_CONFIGURATION_SET` | Optional, for delivery events |
| `SITE_URL` | The booking site (`https://<domain>`), linked from texts so clients can change a booking |
| `REMINDER_HOUR` | Shop-time hour for day-before reminders; default 10 |
| `WAITLIST_DAYS` | How many days ahead full days get a waitlist, 1–31; default 21 |
| `PAYMENT_HANDLES` | How clients pay you, as the payment reminder words it: `Venmo @your-name or Zelle (555) 123-4567`. Empty sends no payment reminders |
| `VERIFICATION_SECRET` | Optional (SecureString): signs booking codes. Empty derives one from the Square access token |

New settings reach a function on its next cold start; redeploy to apply them at once.

Locally, `TEXTING_MODE=fake` prints texts to the terminal instead of sending them.

## 5. Turn off Square's client texts

Once the shop's number is live and you've seen a confirmation and a reminder arrive:
Square Dashboard → **Appointments → Settings → Communications**, and turn off text (and
email, if you like) for confirmations and reminders, so clients don't get both. Until
then, leave Square's on. Clients who haven't agreed to the shop's texts then hear nothing
by text; Square's emails can stay on for them.
