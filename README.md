# Kodnexus AI Sales Intelligence

Internal AI-assisted business development, automatic lead discovery, company research, contact enrichment, CRM, and personalized outreach platform for **Kodnexus**.

- **Prototype Reference:** Upgrade 2 is locked as the UI/UX and workflow reference.
- **Operating Model:** Internal-first, zero-budget target (not guaranteed), incremental phase-by-phase build (Phases 0–9).
- **Primary Core:** Automatic lead discovery remains mandatory; manual entry and CSV imports are secondary.

## Run workspace onboarding locally

Use the root `.env` and the names in [`.env.example`](.env.example). Apply migrations `0001`–`0008` in order for live onboarding, Foundation, and Company Intelligence. After `npm ci`, launch the API and web app in separate terminals.

```sh
npm --workspace=@kodnexus/api run dev
npm --workspace=@kodnexus/web run dev
```

Open the URL printed by Vite. Its development proxy forwards `/api/v1` to the local API. A deployed web app needs equivalent same-origin routing to the API. With no browser Supabase configuration the app opens in local preview. A configured app also offers **Continue in Local Preview** on the sign-in screen.
