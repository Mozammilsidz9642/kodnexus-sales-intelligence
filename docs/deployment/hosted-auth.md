# Hosted Supabase Auth on Cloudflare Pages

## URL configuration

Copy the actual HTTPS frontend URL from the Pages dashboard. In **Supabase → Authentication → URL Configuration**, set **Site URL** to the canonical production Pages origin without a trailing slash. For example, use `https://<pages-project>.pages.dev`. Use the frontend origin because that is where users open the app. [Supabase Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

| Environment | Default sign-up confirmation return | Workspace invitation form |
| --- | --- | --- |
| Production Pages | `https://<pages-project>.pages.dev/` | `https://<pages-project>.pages.dev/?invite=1` |
| Approved Pages preview | The Site URL of the Supabase project used by that preview | `https://<branch-alias>.<pages-project>.pages.dev/?invite=1`, using the actual alias from Pages |

The current app sends neither `emailRedirectTo` for sign-up nor `redirectTo` for OTP. The default sign-up confirmation already uses **Site URL**, so **Redirect URLs** needs no additional entry for either flow. If explicitly authorized return URLs are configured later, allowlist only the exact approved frontend roots with a trailing slash, such as `https://<pages-project>.pages.dev/` or `https://<branch-alias>.<pages-project>.pages.dev/`. Remove stale preview destinations. [Supabase Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [Pages preview aliases](https://developers.cloudflare.com/pages/configuration/preview-deployments/#preview-aliases)

The invitation link opens `/?invite=1` as an ordinary browser link. With production and preview sharing a Supabase project, emails generated from either environment link to the same **Site URL**. To finish an OTP test on a preview, open the approved preview's `/?invite=1` manually and enter the code there. The preview must use the same Supabase project for its browser settings and its Render backend. If a preview already has a separate test Supabase project, set that project's **Site URL** to the approved preview origin. [Pages and Render settings](deployment-readiness.md#cloudflare-pages-setup)

The web app uses the root page for password sign-in and sign-up, and the `invite=1` query for code entry. It has no dedicated `/auth/callback`, `/invite`, or password-reset route. Adding those paths to the allowlist would not implement those flows. `/api/v1/workspaces/invitations/verify` is the same-origin POST endpoint used by the form. [Auth screen](../../apps/web/src/components/AuthWorkspaceGate.tsx) · [Invitation form](../../apps/web/src/components/InvitationSignIn.tsx) · [Verification route](../../apps/api/src/routes/invitations.ts)

## Email, confirmation, and OTP settings

1. Under **Authentication → Sign In / Providers**, enable **Email** and **Confirm email**. Keep new user signups enabled for first-time invitees. Confirm email should yield `mailer_autoconfirm: false` in the Auth settings response. Enabling it affects future sign-ups. [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates)
2. In the **Email** provider settings, use a six-digit code. The application accepts 6–10 digits. The default email OTP expiry is one hour and the default resend interval is 60 seconds. Follow the configured limit during tests and request a fresh code after expiry. [Supabase email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless#with-otp)
3. Under **Authentication → Email Templates**, edit **Magic Link** and **Confirm signup** as shown below. Team & Audit calls email `signInWithOtp`. Supabase Auth can use **Confirm signup** for a new or unconfirmed recipient when email confirmations are enabled. Existing confirmed accounts use **Magic Link**. The Supabase **Invite user** template belongs to the separate Auth admin invite flow. [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates) · [Supabase Auth implementation](https://github.com/supabase/auth/blob/master/internal/api/magic_link.go)

### Magic Link template

```html
<p>Your Kodnexus sign-in code is <strong>{{ .Token }}</strong>.</p>
<p><a href="{{ .SiteURL }}/?invite=1">Open Kodnexus to verify your email</a>.</p>
<p>Enter this code and the email address that received this message.</p>
```

### Confirm signup template

```html
<p>If you received a workspace invitation, use code <strong>{{ .Token }}</strong>.</p>
<p><a href="{{ .SiteURL }}/?invite=1">Open Kodnexus to enter your code</a>.</p>
<p>If you created a password account yourself, <a href="{{ .ConfirmationURL }}">confirm your account</a>.</p>
```

For a workspace invite, choose the code-entry link. The account confirmation link can consume the same challenge, and confirming an Auth account alone leaves the workspace membership pending. If that happens, request a fresh code and verify it in Kodnexus. The emailed link to the code-entry form contains no token. [Invitation activation migration](../../supabase/migrations/0015_team_invitation_otp.sql)

## SMTP for external invitees

For recipients outside the Supabase project team, configure **Authentication → Emails → SMTP Settings** with an approved sender, SMTP host, port, username, and password. Keep those credentials in Supabase Auth. The default Supabase mailer restricts recipients to the project team and has a low shared send limit. Prefer test inboxes already supported by an authorized sender within the ₹0 plan. [Supabase custom SMTP and default mailer limits](https://supabase.com/docs/guides/auth/auth-smtp)

Supabase Auth sends these transactional codes directly. Worker SMTP or Resend delivery credentials do not configure Auth mail. For delivery failures, check the safe error in **Team & Audit**, the Supabase Auth Logs, and the SMTP provider's delivery result before retrying. Keep automatic live outreach disabled.

## Hosted verification checklist

1. Confirm [migrations through `0015`](database-migrations.md) and the Pages-to-Render route. On the Pages domain, check `/api/v1/health` once and confirm `supabaseConfigured: true`.
2. With a disposable password-signup account, verify the account confirmation email returns to the configured **Site URL**. Complete password sign-in if prompted.
3. From **Team & Audit**, invite a test recipient that has never signed up. Check that the membership stays **Invited** until the user enters the emailed code at `/?invite=1`. Repeat with an existing confirmed Auth user in a test workspace to exercise the **Magic Link** template.
4. Verify the browser POST to `/api/v1/workspaces/invitations/verify` succeeds, the invited role and workspace are correct, and the invitation query clears. An expired code should require a resend. A valid code for an account with neither an active membership nor a matching pending invitation must not grant workspace access.
5. In a separate manager session, revoke the test membership and confirm the audit event. In the invitee's existing session, verify that the next workspace request is rejected. Keep OTP codes and session tokens out of logs and screenshots.
