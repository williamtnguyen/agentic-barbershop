# Payments API

A small API for the owner's assistant (or any script) to reconcile payments that come in
outside Square: list unpaid appointments, mark one paid with the transaction it was paid
with, and undo a mark. Code: `services/agent/src/agent_service/payments_api.py`.

- **Its own key.** The admin sign-in doesn't open it, and its key opens nothing else.
- **Square stays the record.** A mark is an external payment against the booking, the same
  as marking it paid on the admin page, with the transaction ID in the payment's note.
- **No messages.** Nothing here texts or emails a client.

## The key

Admin page → Manage → **Assistant payments key** → **Make a key**. The key is shown once:
copy it into wherever the assistant keeps secrets. Only its SHA-256 hash is kept (in the
data bucket, under `payments-api/`).

- **Make a new key** replaces the old one, which stops working at once.
- **Revoke** turns the API off until a new key is made.

Never put the key in docs, code, chat or a commit. The examples below read it from an
environment variable:

```sh
export PAYMENTS_API_KEY=...   # from the admin page
export API=https://<your-site>/api   # locally: http://localhost:8000
```

## Calls

Every call sends `Authorization: Bearer $PAYMENTS_API_KEY`.

### List unpaid appointments

```sh
curl -s "$API/reconcile/unpaid?days=30" -H "Authorization: Bearer $PAYMENTS_API_KEY"
```

`days`: how far back to look, 1–120 (default 60). Only appointments that have started are
listed, oldest first. There's no phone number or email.

```json
{
  "timezone": "America/Los_Angeles",
  "appointments": [
    {
      "id": "BOOKING_ID",
      "reference": "#7KQ2XD",
      "client": "Sam Lee",
      "start": "2026-11-19T12:00",
      "service": "Clipper Cut",
      "price_cents": 3000
    }
  ]
}
```

`start` is shop-local time, in the `timezone` given.

### Mark one paid

```sh
curl -s -X PUT "$API/reconcile/appointments/BOOKING_ID/payment" \
  -H "Authorization: Bearer $PAYMENTS_API_KEY" -H "Content-Type: application/json" \
  -d '{"method": "Venmo", "amount_cents": 3000, "transaction_id": "4321987650001"}'
```

- `method`: `Venmo`, `Zelle`, `Apple Cash` or `Cash`.
- `amount_cents`: what was paid, tip included.
- `transaction_id`: the payment's ID in Venmo, Zelle or Apple Cash. For cash, anything unique,
  such as `cash-2026-11-19-sam`. Letters, digits and `. _ : -`, up to 100.
- `allow_shared` (optional, default `false`): `true` lets one transaction pay for more than
  one appointment, such as two cuts paid for in one Venmo.

```json
{
  "id": "BOOKING_ID",
  "payment_id": "SQUARE_PAYMENT_ID",
  "method": "Venmo",
  "amount_cents": 3000,
  "transaction_id": "4321987650001",
  "recorded": true
}
```

What can come back:

| Status | Meaning |
| --- | --- |
| 200, `recorded: true` | Marked paid. |
| 200, `recorded: false` | Already marked with this transaction; nothing changed. Sending the same request again is safe. |
| 409 | Already paid another way (card, or another transaction), or this transaction already paid another appointment. `detail` says which. |
| 404 | No appointment has that ID. |
| 422 | The request isn't valid (`detail` says why). |

### Undo a mark

```sh
curl -s -X DELETE "$API/reconcile/appointments/BOOKING_ID/payment" \
  -H "Authorization: Bearer $PAYMENTS_API_KEY"
```

204 when undone, or when there was nothing to undo; Square shows the payment as refunded.
409 when the payment wasn't marked through this API (a card payment, or one marked on the
admin page): the owner undoes those in the app.

## Limits and errors

- 30 calls a minute per key, and 10 wrong keys a minute per caller: past that, 429. Wait a
  minute. API Gateway's throttle also caps the whole API.
- 401: the key is wrong, replaced or revoked.
- 502: Square didn't answer. Try again later; a retry of a mark never records it twice.

## The change log

Every mark, undo, new key and revoke is one line in the API's CloudWatch logs, starting
`payments-api-audit`, with the booking, Square payment, method, amount, transaction and the
key's last four characters. Find them in CloudWatch Logs Insights:

```
fields @timestamp, @message | filter @message like /payments-api-audit/ | sort @timestamp desc
```

Logs are kept for two weeks; Square keeps the payments themselves for good.
