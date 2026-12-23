# Instagram: bring posts onto styles

The admin page's Styles tab can copy photos and videos from the shop's Instagram onto a
style (`agent_service.instagram`). It uses Meta's **Instagram API with Instagram Login**,
which reads a **Business or Creator** account's own posts. Copies are kept in the shop's
own storage, so the site never depends on Instagram's links.

You make one token in Meta's dashboard and save it in Parameter Store. The app renews it
every week (from the admin page and the daily job), so it doesn't expire after its 60 days.

## 1. Make the Meta app (once, about 10 minutes)

1. Check the Instagram account is **Business** or **Creator**: Instagram app → Settings →
   Account type and tools.
2. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps), sign in with
   the Facebook account you use for business, and choose **Create app**.
   - Use case: **Other**, then app type **Business**.
   - Name it anything (only you see it). Pick no business portfolio, or yours if you have one.
3. In the app, open **Add products**, find **Instagram**, and choose **Set up**.
4. Open **Instagram → API setup with Instagram business login**.
5. Under **1. Generate access tokens**, choose **Add account** and sign in to the shop's
   Instagram. Accept what it asks: basic profile and media access.
6. Next to the account, choose **Generate token**. Copy it. Treat it like a password:
   don't paste it in chats, email or GitHub.

The app can stay in Development mode: it only reads the shop's own account, which you
added yourself, so no App Review is needed.

## 2. Check it works (optional, 1 minute)

In the Codespace (or any terminal). The token isn't shown or saved:

```bash
read -rs IG_TOKEN && curl -s "https://graph.instagram.com/v26.0/me/media?fields=id,media_type,media_url&limit=3&access_token=$IG_TOKEN" | head -c 600; echo; unset IG_TOKEN
```

You should see your three newest posts with `media_url` links. An error with `code: 190`
means the token was copied wrong or has expired: generate another.

## 3. Save it

Paste the token at the silent prompt:

```bash
read -rs V && aws ssm put-parameter --type SecureString --overwrite \
  --name /agentic-barbershop/INSTAGRAM_ACCESS_TOKEN --value "$V"; unset V
```

(Add `--profile beta` in the Codespace; leave it off in CloudShell.) Then restart the API so
it reads the new setting:

```bash
FN=$(aws lambda list-functions --query "Functions[?starts_with(FunctionName, 'Shop-prod-Api')].FunctionName" --output text)
aws lambda update-function-configuration --function-name "$FN" --description "instagram $(date +%s)" >/dev/null && echo restarted
```

## 4. Use it

Admin → **Styles** → **Edit** a style → **From Instagram**. Tap a post to copy it onto the
style. Carousels are split into their photos and videos.

- A dimmed post is one Instagram doesn't share the file of, most often a reel with
  licensed music. Save the video to your phone and upload it from the camera roll instead.
- Videos play muted on a loop on the consult's picks, with the reel's cover as the still.

## When it stops working

The admin page says "The Instagram connection has expired". This happens if nobody used it
and the daily job couldn't renew it for 60 days, or if you changed the Instagram password or
removed the app. Generate a new token (step 1.6) and save it (step 3). A new token in
Parameter Store always replaces the renewed one.
