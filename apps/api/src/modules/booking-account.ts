import { UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { forbidden } from '../common/errors';
import type { PrismaService } from '../common/prisma.service';

/**
 * A booking login's customer account as it is now (shared with masked calling): a login staff removed or deactivated
 * stops at once, and one moved to a company account acts for that account.
 */
export async function bookingAccount(prisma: PrismaService, userId: string) {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { active: true, role: true, partyId: true, phone: true } });
  if (!row || !row.active || row.role !== Role.CUSTOMER) throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Incorrect login details' });
  if (!row.partyId) throw forbidden();
  const party = await prisma.party.findUnique({ where: { id: row.partyId } });
  if (!party || !party.roles.includes('CUSTOMER')) throw forbidden();
  return { party, phone: row.phone };
}
