# Plan 1 deployment smoke test

Use an internal test workspace and controlled test inboxes. Keep the deployment at ₹0/month, GitHub Worker Batch in manual dry-run mode, and automatic outbound email dispatch disabled.

## Commit and deploy

1. Review `git status --short` and run `git diff --check`. Stage only the reviewed source, tests, and deployment docs. Run `git diff --cached --name-only` and confirm it contains no real `.env` files or credentials. Record the commit SHA and wait for **CI / validate** to pass on that commit.
2. Check the hosted migration history and apply only missing migrations in order through `0015`. Confirm the hosted objects and grants, then configure Auth Site URL, redirect allowlists, confirmation, OTP templates, and SMTP for the test inboxes. [Database setup](database-migrations.md) · [Hosted Auth setup](hosted-auth.md)
3. Deploy the reviewed commit to Render Free using the repo root, the documented build and start commands, and `/health` as the Render health-check path. Deploy the same commit to Cloudflare Pages with the public Supabase build values and the `RENDER_API_ORIGIN` Function binding in the environment you are testing. Check that neither service dashboard shows an active paid resource. [Deployment settings](deployment-readiness.md)

## Verify the hosted app

1. Open the Pages origin at `/api/v1/health`. Expect HTTP 200, JSON, `ok: true`, and `supabaseConfigured: true`. The flag checks configuration presence. The following sign-in and workspace reads verify connectivity. In a signed-out browser, `/api/v1/workspaces` must return 401. Open the Pages home and confirm that its static assets load from Pages.
2. As Founder, open **Team & Audit**, invite a controlled non-member inbox as Researcher, and confirm the status is **Invited**. Open the delivered link at the approved Pages origin, or open `/?invite=1` and enter the emailed code if the template provides a code without a link. Verify the code in a separate browser profile. Confirm the invited membership becomes active with the assigned role, the right workspace opens, and the audit log records the invitation and activation. Check that an incorrect code fails and the successfully used code cannot activate access again. If delivery fails, use the safe UI error and the Supabase Auth logs to check confirmation, template, SMTP, and provider limits before requesting another code. Keep codes and tokens out of screenshots and logs.
3. Exercise each role in a separate signed-in browser session. Check both the UI controls and server responses. For a denied control, use an otherwise valid request scoped to the test workspace and expect HTTP 403 from the API. Check the last-Founder protection using a controlled update rather than removing the only account with Founder access.

   | Role | Expected result |
   | --- | --- |
   | Founder | Can invite members, manage schedules, and approve Stage A and Stage B in order on a test lead. Can assign Founder. Cannot deactivate or remove the last active Founder. |
   | Admin | Can manage non-Founder members, schedules, and approvals. Cannot assign Founder. |
   | Business Developer | Can manage ICPs and campaigns, and edit outreach drafts and suppression entries. Cannot manage the team, edit schedules, or grant Stage A or B approval. |
   | Researcher | Can request research and add CRM notes. Cannot edit team or schedule settings, approve outreach, or edit suppression entries. |
   | Viewer | Can read workspace data permitted to that role. Cannot mutate it. |

4. Keep an invited user's live session open. As Founder or Admin, deactivate that member from **Team & Audit** and confirm the audit event. Use the revoked session to make a fresh request for that workspace, such as opening **Lead Discovery**. Expect HTTP 403 and closure of the workspace shell. With no data request, focus the tab or wait for the roughly 30-second membership refresh. Refresh the page and confirm the workspace stays unavailable. A Supabase session can stay signed in while the revoked membership loses access. Check that an unrelated workspace membership still works if the test user has one.
5. Open Pages in a fresh browser profile with no saved theme. Verify Light on first load. Switch to Dark and check charcoal surfaces, readable text and badges, and visible disabled controls, then reload and verify Dark persists. Switch back to Light and reload again. Check sign-in, Overview, workflow navigation, and Team & Audit at desktop and narrow widths.

## Verify the Render Free cold start

1. Close all signed-in tabs on the test deployment, including preview tabs that use the same Render origin. Ask other testers to stop API traffic. Signed-in tabs refresh workspace membership about every 30 seconds, so an open tab can prevent idle sleep. Leave the API idle for at least 15 minutes without issuing health checks or opening the app during the wait. [Render Free idle behavior](https://render.com/docs/free#spinning-down-on-idle)
2. Reopen the Pages app in the same signed-in browser profile. Use this normal navigation to wake Render. Record the first request outcome and elapsed time in DevTools without recording any authorization headers. If Render responds with a loading page or a temporary upstream failure, the app should show **Could not load your workspaces** and **Try again**. If the first request waits and returns JSON, the workspace can load directly. Render says a wake typically takes about a minute. [Render Free idle behavior](https://render.com/docs/free#spinning-down-on-idle)
3. If the error screen appears, wait for Render to wake, click **Try again** once, and confirm `GET /api/v1/workspaces` recovers and the workspace opens with the existing session. If a tab's data load failed during a wake, use its **Retry** control or reopen the tab. For any interrupted invite, verification, or save, check whether the first action completed before submitting it again. Record the observed outcome and check Render logs if JSON responses still fail after wake-up.

## Verify the local scheduler

From the repository root, run the dry-run first. Expect `{"mode":"dry-run","scheduler":true,"liveDispatch":false,"claimed":0}`.

```sh
npm --workspace=@kodnexus/worker run run:scheduler -- --dry-run
```

For the live smoke check, use the UUID of the approved internal test workspace and confirm the intended task schedules and provider access before running. A live pass can claim work, update the database, and call configured discovery and AI providers. The scheduled delivery task only reconciles existing delivery attempts. [Local worker settings and safeguards](local-workers.md)

```sh
npm --workspace=@kodnexus/worker run run:scheduler -- --live --workspace WORKSPACE_UUID --once
```

Open **Overview → Worker status** and verify the outcome for each due, enabled task. Waiting or disabled tasks may do no work. For any task that runs, check the last and next execution times and inspect any failure in the dashboard and operator output. Confirm scheduled delivery produced no new outbound message. Record the commit SHA, Pages and Render deployments, migration version, and the outcomes of each hosted check before marking the test deployment ready.
