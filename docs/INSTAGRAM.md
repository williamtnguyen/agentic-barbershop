# Instagram: bring posts onto styles

The admin page's Styles tab can copy photos and videos from the shop's Instagram onto a
style (`agent_service.instagram`). It uses Meta's **Instagram API with Unified Login**, the
setup Meta gives new apps. Only the owner connects, once, from the admin page; clients
never see or connect anything. Copies live in the shop's own storage, so the site never
depends on Instagram's links.

Connecting gives the API a system-user token that **doesn't expire**, kept in the data
bucket and never sent to the browser. Connect again only if you revoke the app in Meta,
change the shop's Instagram account, or delete the Meta app.

## 1. Make the Meta app (once)

You need a **business portfolio** in Meta (business.facebook.com); Unified login requires
one. The Instagram account must be **Business** or **Creator**, and added to the portfolio
(Business settings → Accounts → Instagram accounts).

1. At [developers.facebook.com/apps](https://developers.facebook.com/apps), **Create app**.
   Use case: **Manage messaging & content on Instagram**. Connect your business portfolio.
2. Open the use case (**Customize**) → **API setup with Unified login**.
3. **Create new configuration**:
   - Login variation **General**, access token **System-user access token**, expiration
     **Never**.
   - Assets: the shop's **Instagram account** (no ad account needed).
   - Permissions: **instagram_basic** is all this needs; remove the rest if it lets you.
4. **Redirect URL**: register exactly your site's address plus
   `/api/admin/instagram/callback` (for example `https://example.com/api/admin/instagram/callback`,
   with your own domain), and **Save**. It must match `SITE_URL` exactly.
5. Copy three values:
   - **App ID** and **App secret**: App settings → Basic (the secret needs a password to show).
   - **Configuration ID**: on the configuration you made in step 3.

The app can stay in Development mode: it only reads the shop's own account, and you're its
admin, so no App Review is needed.

## 2. Save the three values

In the Codespace terminal (add `--profile beta`; leave it off in CloudShell). The secret's
prompt is silent:

```bash
aws ssm put-parameter --profile beta --type String --overwrite --name /agentic-barbershop/META_APP_ID --value "PASTE_APP_ID"
aws ssm put-parameter --profile beta --type String --overwrite --name /agentic-barbershop/INSTAGRAM_CONFIG_ID --value "PASTE_CONFIG_ID"
read -rs V && aws ssm put-parameter --profile beta --type SecureString --overwrite --name /agentic-barbershop/META_APP_SECRET --value "$V"; unset V
```

`SITE_URL` must already be set to the site's address (it is if texts or Square webhooks
work). Then restart the API so it reads them:

```bash
FN=$(aws lambda list-functions --profile beta --query "Functions[?starts_with(FunctionName, 'Shop-prod-Api')].FunctionName" --output text)
aws lambda update-function-configuration --profile beta --function-name "$FN" --description "restart $(date +%s)" >/dev/null && echo restarted
```

## 3. Connect (once, on the admin page)

Admin → **Styles** → **Edit** any style → **From Instagram** → **Connect Instagram**. Sign in
with Meta, pick the business portfolio and the shop's Instagram, and approve. You land back
on Styles with "Instagram is connected".

## 4. Use it

**From Instagram** shows your posts, newest first; carousels are split into their photos
and videos. Tap one to copy it onto the style.

- A dimmed post is one Instagram doesn't share the file of, most often a reel with
  licensed music. Save the video to your phone and upload it from the camera roll instead.
- Videos play muted on a loop on the consult's picks, with the reel's cover as the still.
- **Disconnect** (under From Instagram, or on the admin page's Manage tab) forgets the connection; posts already added stay.
- **Is it still working?** The admin page's **Manage** tab asks Instagram each time it opens (and on **Check**): "Connected as @…, and working", or, if Instagram turned the connection down (access removed in Meta, a password change), what it said and a **Connect again** button.

## When it doesn't connect

You land back with "Instagram didn't connect". Check, in this order:
- The redirect URL in the configuration matches `SITE_URL` + `/api/admin/instagram/callback`
  exactly (https, no trailing slash).
- You picked the shop's Instagram account when Meta asked, and it's in the portfolio.
- The three values above are saved, and the API was restarted after.
- The API's logs (CloudWatch, the `Shop-prod-Api` function) say "connecting Instagram
  failed" with Meta's reason.
