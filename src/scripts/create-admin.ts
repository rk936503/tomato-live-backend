import 'dotenv/config';
import { hashPassword } from '../auth/password';
import { loadEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';

/** Creates an admin from ADMIN_EMAIL and ADMIN_PASSWORD. There is no HTTP way to do this. */
async function main(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password || password.length < 12) {
    throw new Error('Set ADMIN_EMAIL, and ADMIN_PASSWORD with at least 12 characters');
  }
  const prisma = new PrismaService(loadEnv(process.env));
  try {
    const admin = await new UsersService(prisma).create({
      email,
      passwordHash: await hashPassword(password),
      name: 'Admin',
      role: 'ADMIN',
    });
    console.log(`Created admin ${admin.email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
