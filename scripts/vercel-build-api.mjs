#!/usr/bin/env node
/**
 * Build of the Vercel API project (apps/api/vercel.json runs it from the repository root):
 *  1. builds the API and the workspace packages it uses (turbo);
 *  2. production deployments only (VERCEL_ENV=production, or MIGRATE_ON_BUILD=1): applies database migrations over
 *     the direct, unpooled connection (DATABASE_URL_UNPOOLED from the Neon integration) and sets the repairos_app
 *     password; `prisma migrate deploy` only applies what is missing, so every build can run it safely;
 *  3. when DEMO_SEED=1: loads the staging demo data (the seed itself refuses unless REPAIROS_ENV=staging and
 *     DEMO_PASSWORD are set too). Remove DEMO_SEED afterwards, or every deploy resets the demo shops.
 * Preview deployments skip 2 and 3, so a pull request never changes the database. Prints no secrets.
 */
import { execSync } from 'node:child_process';

const run = (cmd, env = process.env) => {
  console.log(`[vercel-build-api] $ ${cmd}`);
  execSync(cmd, { stdio: 'inherit', env });
};

run('pnpm turbo run build --filter=@repairos/api');

const migrate = process.env.VERCEL_ENV === 'production' || process.env.MIGRATE_ON_BUILD === '1';
if (!migrate) {
  console.log(`[vercel-build-api] VERCEL_ENV=${process.env.VERCEL_ENV ?? 'unset'}: no migrations or seed (production deployments only)`);
  process.exit(0);
}

const { resolveMigrationUrl } = await import('../packages/db/dist/index.js');
const env = { ...process.env, DATABASE_URL: resolveMigrationUrl(process.env) };

// Failed migrations that are known to have changed nothing (Postgres ran the whole file as one transaction and it
// rolled back), so marking them rolled back and applying the fixed file again is safe. Only names listed here are
// touched; a database where the migration is not in the failed state answers with an error, which is ignored.
//  - 20270105120000_sprint7_review_imports_beta: failed on Neon with 42501 "must be owner of function" (staging P3009,
//    fixed in the migration by SET ROLE repairos_definer). Remove this entry once every database has applied it.
const KNOWN_ATOMIC_FAILURES = ['20270105120000_sprint7_review_imports_beta'];
for (const name of KNOWN_ATOMIC_FAILURES) {
  try {
    run(`pnpm --filter @repairos/db exec prisma migrate resolve --rolled-back ${name}`, env);
  } catch {
    console.log(`[vercel-build-api] ${name} is not a failed migration here: nothing to resolve`);
  }
}

run('pnpm db:migrate', env);

if (process.env.DEMO_SEED?.trim() === '1') run('pnpm db:seed:staging', env);
else console.log('[vercel-build-api] DEMO_SEED is not 1: demo data not loaded');
