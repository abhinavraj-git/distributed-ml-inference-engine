# f2-2 Tasks

Precondition (not a task; the user checks it before `/build`): Postgres is running.

All commands run from `api/`. Every command that needs `DATABASE_URL` is prefixed with `set -a; . ../.env; set +a;`. No task starts the API server.

- [x] 1. Run `npm install @prisma/client@7 @prisma/adapter-pg@7 pg`, then `npm install -D prisma@7`. Confirm that `prisma`, `@prisma/client` and `@prisma/adapter-pg` show `^7.x` in `package.json`. Files: `api/package.json`, `api/package-lock.json`
- [x] 2. Create `api/prisma/schema.prisma` containing:
  - a `generator client` block with `provider = "prisma-client-js"`
  - a `datasource db` block with `provider = "postgresql"` and no `url`
  - the `JobStatus` enum and `Job` model, copied exactly from the spec

  Files: `api/prisma/schema.prisma`
- [x] 3. Create `api/prisma.config.js` in CommonJS. It requires `{ defineConfig, env }` from `prisma/config` and does `module.exports = defineConfig({ schema: 'prisma/schema.prisma', migrations: { path: 'prisma/migrations' }, datasource: { url: env('DATABASE_URL') } })`. Use no dotenv and no default value. Files: `api/prisma.config.js`
- [x] 4. Run `set -a; . ../.env; set +a; npx prisma migrate dev --name init`. Never use `db push`. If it reports drift or asks for a reset, stop and report. Files: `api/prisma/migrations/` (generated)
- [x] 5. Run `set -a; . ../.env; set +a; npx prisma generate`. Confirm that the client lands in `node_modules/.prisma/client` and that no `.ts` file is created in the source tree. Files: `api/node_modules/.prisma/client` (git-ignored)
- [x] 6. Create `api/src/db.js`:
  - It requires `PrismaClient` from `@prisma/client` and `PrismaPg` from `@prisma/adapter-pg`.
  - It throws `new Error('DATABASE_URL is not set')` if the variable is missing or empty.
  - It builds `new PrismaPg({ connectionString: process.env.DATABASE_URL })`, then `new PrismaClient({ adapter })`.
  - It ends with `module.exports = prisma`.

  Files: `api/src/db.js`
- [x] 7. Remove the placeholder `api/prisma/.gitkeep`, which `schema.prisma` replaces. Files: `api/prisma/.gitkeep`
