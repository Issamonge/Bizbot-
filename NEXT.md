# Next steps

Stopped on 2026-12-16 while deploying the public website.

## Done

- Production build passes: `npm run build` (exit 0).
- Embedded frontend bundle refreshed in `src/convex/embedded`.
- Added `vercel.json` for the Vite build and SPA routing.

## Blocked on Convex production deployment

- The only `CONVEX_DEPLOY_KEY` in this workspace is a **dev** key
  (`dev:opulent-ermine-467`). `npx convex deploy --dry-run` targets the dev
  deployment `opulent-ermine-467`, not production.
- The Convex CLI does not allow creating a production deployment with a deploy
  key. Do this in the Convex dashboard:
  1. Open https://dashboard.convex.dev/t/issa-hakizimana/forje
  2. Create or open the production deployment.
  3. Production deployment -> Settings -> Deploy Keys -> create a key.
  4. Save it in Freebuff under Settings -> Project settings -> Secrets as
     `CONVEX_DEPLOY_KEY`.
- Then run `npx convex deploy --yes` and copy the production `*.convex.cloud`
  URL.
- Set production Convex env vars (names used on dev): `SITE_URL` (the final
  Vercel URL), `JWT_PRIVATE_KEY`, `JWKS`, `VLY_CONVEX_AUTH_ISSUER`, and
  `GEMINI_API_KEY` if the builder should work in production. Email OTP has no
  `VLY_INTEGRATION_KEY`, so guest mode is the working sign-in path.

## Blocked on Vercel login

- Vercel CLI is installed through npx but not logged in.
- An interactive `vercel login` is waiting in the shared terminal. Open the
  device link shown there to sign in. If the code expired, run
  `npx --yes vercel@latest login` again.
- After login, set `VITE_CONVEX_URL` to the production Convex URL, then run:
  `npx --yes vercel@latest --prod` in this folder.
- Check the live URL in a browser: page loads, no console errors, type an idea
  and a build starts.

## Not done

- No live URL exists yet.
