This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## How sites are served and released (release E)

Every customer site is served by ONE shared site server, the origin function
(`vivreal-sites`), behind the multi-tenant edge. There is no app per site and no
per-site build. The server finds a request's site from its host through the
site register (`src/lib/hosting/`), renders its pages under `/sr/<site>/<version>`
and keys every cache by site and version.

- **Content changes never start a build.** A Studio save, an agent edit or a
  direct write bumps the site's version, and every content read carries it
  (`v=`), so the next request renders the new content. After a direct Mongo
  write, send `site.updated` so the version moves.
- **Two front-door builds stay on Amplify**: the marketing site and the help
  centre, built with `VIVREAL_SITE_MODE=fixed` from `stable`, which stays their
  release branch.
- **`main`** is integration; merging to it touches no live site.
- **A release is one explicit step**, the release workflow
  (`.github/workflows/promote-stable.yml`, `workflow_dispatch` from `main` only).
  Its dispatches build the idle slot of the origin function at the release
  commit (`build-idle`), fast-forward `stable` and start the two front-door
  builds pinned to that commit (`release-frontdoors`), then, after the release
  engineer's classified full-fleet diff has been read by an owner, flip the live
  slot (`flip`, which takes the diff's sha256). **Rollback is the same flip
  back** (`flip-back`), with no build.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
