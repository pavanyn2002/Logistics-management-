import { Prisma, Role } from '@prisma/client';
import { DomainError, notFound } from '../common/errors';
import { PushService } from './push';

/**
 * Writes to staff accounts, shared by UsersController (an edit that changes nothing about who can approve) and
 * ApprovalsService (one a second approver approved, task L45). Plain functions on a transaction, so neither imports
 * the other. A password arrives already hashed.
 */

type Tx = Prisma.TransactionClient;

export const USER_SELECT = { id: true, email: true, phone: true, name: true, role: true, partyId: true, active: true, createdAt: true } satisfies Prisma.UserSelect;

const PARTNER_ROLES: Role[] = [Role.DRIVER, Role.SUPPLIER];

export interface NewUser {
  email: string;
  name: string;
  role: Role;
}

export interface UserEdit {
  name?: string;
  role?: Role;
  active?: boolean;
}

export function createUser(tx: Tx, u: NewUser, passwordHash: string) {
  return tx.user.create({ data: { email: u.email, name: u.name, role: u.role, passwordHash }, select: USER_SELECT });
}

/** A staff account as an edit finds it; a driver's or supplier's login follows their party, not this. */
export async function editableUser(db: Pick<Tx, 'user'>, id: string) {
  const target = await db.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, active: true } });
  if (!target) throw notFound('User');
  if (PARTNER_ROLES.includes(target.role)) {
    throw new DomainError('PARTNER_LOGIN', "Change a driver's or supplier's access through their party: its status, or a deactivation notice for a driver", 422);
  }
  return target;
}

/** Edits a staff account; a new role, a deactivation or a new password signs it out everywhere. */
export async function updateUser(tx: Tx, id: string, e: UserEdit, passwordHash: string | null) {
  await editableUser(tx, id);
  if (e.active === true) {
    // A login of a suspended party comes back with the party, never around it.
    const held = await tx.user.findUnique({ where: { id }, select: { party: { select: { status: true } } } });
    if (held?.party?.status === 'SUSPENDED') throw new DomainError('PARTY_SUSPENDED', 'This login belongs to a suspended party: activate the party first', 409);
  }
  const user = await tx.user.update({
    where: { id },
    // Switched on or off by hand, the login no longer follows its party's suspension.
    data: { name: e.name, role: e.role, active: e.active, ...(e.active === undefined ? {} : { suspendedWithParty: false }), ...(passwordHash ? { passwordHash } : {}) },
    select: USER_SELECT,
  });
  if (e.active === false || passwordHash || e.role) {
    await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await PushService.forgetDevices(tx, [id]);
  }
  return user;
}
