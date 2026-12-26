# ThumbAI

Generate YouTube thumbnails and blog cover images from a prompt, an image you
already have, or a blog URL.

## Workflows

| Route                    | What it does                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `/studio/text-to-image`  | Describe the thumbnail; the app writes a design prompt and generates it.                               |
| `/studio/image-to-image` | Upload photos (a face, a product) and composite them into a thumbnail.                                 |
| `/studio/blog-cover`     | Paste a blog URL. The page is fetched and read, and a cover image is designed from its actual content. |

Every workflow outputs YouTube (16:9, 1280×720) and Shorts (9:16, 720×1280).

## Stack

- Next.js 15 (App Router) and React 19
- Clerk for authentication
- Prisma and PostgreSQL
- Fal AI for image generation, OpenAI for prompt authoring
- Dodo Payments for checkout (USD, merchant of record)
- Tailwind CSS v4 with shadcn/ui

## Image models

Defined in one place, `src/config/models.ts`. Swapping a model is a change there
rather than in the route handlers.

| Tier    | Endpoint                            | Cost            | Credits |
| ------- | ----------------------------------- | --------------- | ------- |
| Draft   | `openai/gpt-image-2` (medium)       | ~$0.040 / image | 1       |
| Quality | `google/nano-banana-3` (2K)         | ~$0.095 / image | 3       |
| Face    | `bytedance/seedream/v5.5/edit` (2K) | ~$0.065 / image | 3       |
| Photo   | `google/nano-banana-3/edit` (2K)    | ~$0.105 / image | 3       |
| Edit    | `google/nano-banana-3/edit` (2K)    | ~$0.065 / image | 2       |

Face is a new design with a person from the user's photo in it; Photo covers
attached logos and products, and chat edits that redraw a person or the layout.
Seedream has no seed, web search or WebP output, so those designs are saved as
PNG when WebP is asked for.

What Nano Banana 3 renders at depends on the best pack the account has bought.
The server decides it (`src/server/planLevel.ts`) from `LEVEL_QUALITY`:

| Level                     | Size          | Thinking | Draft and edits |
| ------------------------- | ------------- | -------- | --------------- |
| Free (1 credit, 1 design) | 1K            | medium   | no              |
| Standard (Creator Pro)    | 2K            | medium   | yes             |
| Premium (Business Elite)  | 2K, 4K opt-in | high     | yes             |

To give Creator Pro the detailed mode, change `standard.thinking` to `'high'`.

Prompt authoring runs on `PROMPT_MODEL` in the same file, overridable with
`OPENAI_PROMPT_MODEL`.

## Thumbnails from a YouTube link

Pasting a link in the studio's Text tab calls `POST /api/video`
(`src/server/videoBrief.ts`): a Gemini model on fal watches the public video and
takes notes, then the prompt model turns them into three ideas. The user picks
one, says whether they want their face in it (an upload or a still from the
video), answers the style questions and generates as usual.

YouTube refuses transcripts to servers, so private or unreadable videos fall
back to a pasted script. Reading a video takes no credits and is capped per user
in `src/server/rateLimit.ts`. `VIDEO_MODEL` swaps the model; it has to be a
Gemini one, since only those accept YouTube links.

## Getting started

```bash
git clone <repo> && cd thumbai
pnpm install                 # also runs prisma generate
cp .env.example .env        # then fill it in, see below
pnpm db:up               # local Postgres via docker compose
pnpm db:deploy           # apply migrations to it
pnpm dev
```

Open http://localhost:3000.

### Local and production databases are separate

Production runs on Neon. Local runs on a Postgres container, so `next dev`
cannot reach production data.

| File        | Holds                                    | Loaded                |
| ----------- | ---------------------------------------- | --------------------- |
| `.env`      | local `DATABASE_URL` plus all other keys | automatically by Next |
| `.env.prod` | **only** the production `DATABASE_URL`   | never automatically   |

`.env.prod` is not a Next.js convention, which is the point: nothing picks it up
by accident. Production commands opt in explicitly and print the target host
before acting.

| Command                  | Target                                   |
| ------------------------ | ---------------------------------------- |
| `pnpm db:up` / `db:down` | local container                          |
| `pnpm db:migrate`        | local — create and apply a new migration |
| `pnpm db:deploy`         | local — apply existing migrations        |
| `pnpm db:studio`         | local — browse data                      |
| `pnpm db:status:prod`    | production — show migration state        |
| `pnpm db:deploy:prod`    | production — apply migrations            |
| `pnpm db:backup:prod`    | production — `pg_dump` into `backups/`   |

Production deploys run `prisma migrate deploy` before `next build`
(`tools/vercel-build.sh`, pinned in `vercel.json`), so a deploy cannot ship code
ahead of the schema it needs. The dashboard used to override the build command
with `prisma generate && next build`, so merged migrations silently never
reached production; in October 2026 the credit ledger went live without its
table until it was applied by hand.

**Preview deploys share the production database.** They therefore never migrate:
a preview of a PR that changes the schema runs against the old schema and may
error. Giving previews their own database (e.g. Neon branching) would remove
both problems.

After merging a PR that adds a migration, confirm it landed:
`pnpm db:status:prod` should report the schema is up to date.

Back up before migrating production: `pnpm db:backup:prod`. Dumps land in
`backups/`, which is gitignored because they contain real user data.

### Tests

```bash
pnpm db:up   # tests use the same container
pnpm test
```

Tests run against a separate `thumbai_test` database on that container (created
and migrated automatically), never the one `pnpm dev` uses. They cover the paths
where a bug costs money: credit charges and refunds, payment grants under
duplicate delivery, and the guards on paid API calls. Business logic lives in
`src/server/`; route handlers only parse the request and call into it, so tests
call those modules directly.

### Admin tooling

```bash
node --env-file=.env tools/grant-admin.mjs                     # list users (read-only)
node --env-file=.env tools/grant-admin.mjs you@example.com 100 # promote + set credits
```

Email is not unique in the schema, so the script refuses to act when more than
one row matches and prints the ids instead.

### Environment

Copy `.env.example` and fill in every value — the app validates them at startup
via `src/config/env.ts` and will refuse to boot if any are missing.

There is deliberately **no** `NEXT_PUBLIC_FAL_KEY`. Anything prefixed
`NEXT_PUBLIC_` is inlined into the browser bundle, so a Fal credential there is
readable by any visitor and spendable against your account. Uploads go through
`/api/upload`, which holds the key server side.

### Webhooks

Two endpoints need to be reachable from the internet, so use a tunnel
(`ngrok http 3000`) in development:

| Provider | Endpoint                | Purpose                                                                                               |
| -------- | ----------------------- | ----------------------------------------------------------------------------------------------------- |
| Clerk    | `/api/webhook/register` | Creates the local `User` row on sign-up. Without it, sign-in succeeds but every API call returns 401. |
| Dodo     | `/api/webhook/payment`  | Grants credits after a verified payment.                                                              |
| Fal      | `/api/fal/webhook`      | Receives finished generations. Set `NEXT_PUBLIC_FAL_WEBHOOK_URL` to the tunnel origin.                |

Fal deliveries are verified against Fal's ED25519 JWKS, so they must arrive with
their original signature headers intact.

## Scripts

| Command          | Purpose                    |
| ---------------- | -------------------------- |
| `pnpm dev`       | Development server         |
| `pnpm build`     | Production build           |
| `pnpm start`     | Serve the production build |
| `pnpm typecheck` | `tsc --noEmit`             |
| `pnpm format`    | Prettier                   |

## Architecture notes

**Credits are server-authoritative.** They are deducted inside the generation
routes with a conditional update guarded on `credits >= cost`, so concurrent
requests cannot overdraw, and refunded if the provider call fails. Nothing on
the client can move a balance.

**Generation is queued, not blocking.** Both `/api/generate` and `/api/edit`
submit to Fal's queue and return a `request_id`. The browser subscribes to
`/api/result-stream` (SSE, owner-only, capped at 5 minutes) while Fal calls
`/api/fal/webhook` with the result.

**Plan pricing lives in `src/config/plans.ts`.** Checkout sends only a plan id;
the price charged and the credits granted are both resolved server side.

## License

MIT
