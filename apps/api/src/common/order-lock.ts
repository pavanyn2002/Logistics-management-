import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Serialises everything that decides who carries one order: the dispatch engine, a driver accepting or declining,
 * staff starting or stopping a search, and booking or cancelling a carrier.
 */
export async function lockOrder(tx: Tx, orderId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dispatch:' + orderId}))`;
}
