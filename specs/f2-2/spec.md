# f2-2 Prisma schema and first migration

## Goal

Create the Prisma schema from the roadmap and the first migration, on Prisma ORM 7.

## Scope

- Install `prisma@7` (dev), `@prisma/client@7`, `@prisma/adapter-pg@7` and `pg`. Pin `prisma`, `@prisma/client` and `@prisma/adapter-pg` to major 7 in `api/package.json`.
- Read the Prisma 7 docs first. Use a setup that works in plain JavaScript and CommonJS (`require`), with no TypeScript and no build step. This covers the config file extension, the generator block, the driver adapter and where the generated client goes.
- If any required choice needs TypeScript or a build step, stop and report it instead of writing files.
- The database URL comes from `DATABASE_URL` in the environment. The shell loads it from the root `.env`. There is no `api/.env`, no dotenv and no default value.
- Copy this enum and model exactly. Add no fields:

```prisma
enum JobStatus {
  queued
  processing
  done
  failed
}

model Job {
  id          String    @id @default(uuid()) @db.Uuid
  text        String
  status      JobStatus @default(queued)
  label       String?
  score       Float?
  attempts    Int       @default(0)
  error       String?
  apiKey      String    @map("api_key")
  createdAt   DateTime  @default(now()) @map("created_at")
  publishedAt DateTime? @map("published_at")
  startedAt   DateTime? @map("started_at")
  completedAt DateTime? @map("completed_at")

  @@index([status, createdAt])
  @@map("jobs")
}
```

- Run `prisma migrate dev` with the name `init`. Also run `prisma generate` if Prisma 7's `migrate dev` no longer runs it.
- `api/src/db.js` exports one shared `PrismaClient` created with the pg adapter.

## Out of scope

- TypeScript or any build step
- `api/.env`, dotenv, or a default database URL
- Fields beyond the given model
- Queries or endpoints that use the client
- `prisma db push` (schema changes go through migrations only)

## Files

- `api/prisma/schema.prisma` (create)
- `api/prisma/migrations/` (generated)
- The Prisma config file in `api/` (create)
- `api/src/db.js` (create)
- `api/package.json` (edit)
- `.gitignore` (edit only if the generated client folder must be ignored)

## Acceptance criteria

With the root `.env` loaded:

1. `(cd api && npx prisma migrate status)` says the database schema is up to date.
2. `q '\d jobs'` lists `id`, `text`, `status`, `label`, `score`, `attempts`, `error`, `api_key`, `created_at`, `published_at`, `started_at` and `completed_at`, and `status` has the type `"JobStatus"`.
3. `(cd api && node -e "require('./src/db.js')")` exits without error.
