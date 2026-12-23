import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Used only by the Prisma CLI (generate, migrate). `generate` runs during the
// Docker build, where no database exists, so the URL may be absent there.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
