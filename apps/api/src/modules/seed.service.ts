import { Injectable, Logger } from '@nestjs/common';
import { hashPassword } from '../common/crypto';
import { PrismaService } from '../common/prisma.service';
import { DEFAULT_RULES } from '../domain/compliance';

const VEHICLE_TYPES = [
  { code: 'TWO_WHEELER', name: 'Two-wheeler', payloadKg: 20 },
  { code: 'THREE_WHEELER', name: 'Three-wheeler goods carrier', payloadKg: 500 },
  { code: 'TATA_ACE', name: 'Tata Ace / mini truck', payloadKg: 750 },
  { code: 'PICKUP_8FT', name: 'Pickup 8 ft', payloadKg: 1500 },
  { code: 'LCV_14FT', name: 'LCV 14 ft', payloadKg: 4000 },
  { code: 'LCV_17FT', name: 'LCV 17 ft', payloadKg: 5000 },
  { code: 'LCV_19FT', name: 'LCV 19 ft', payloadKg: 7000 },
  { code: 'TRUCK_22FT', name: 'Truck 22 ft (6-wheel)', payloadKg: 10000 },
  { code: 'CONTAINER_32FT_SXL', name: 'Container 32 ft single axle', payloadKg: 7500 },
  { code: 'CONTAINER_32FT_MXL', name: 'Container 32 ft multi axle', payloadKg: 15000 },
  { code: 'TRUCK_10W', name: 'Truck 10-wheel', payloadKg: 18000 },
  { code: 'TRUCK_12W', name: 'Truck 12-wheel', payloadKg: 25000 },
  { code: 'TRUCK_14W', name: 'Truck 14-wheel', payloadKg: 30000 },
  { code: 'TRAILER_40FT', name: 'Trailer 40 ft', payloadKg: 28000 },
];

/** Reference data every installation needs. Safe to run repeatedly; never overwrites edits made in the app. */
@Injectable()
export class SeedService {
  private readonly logger = new Logger('Seed');
  constructor(private readonly prisma: PrismaService) {}

  async run(env: NodeJS.ProcessEnv = process.env) {
    await this.prisma.vehicleType.createMany({ data: VEHICLE_TYPES, skipDuplicates: true });
    await this.prisma.complianceRule.createMany({ data: DEFAULT_RULES, skipDuplicates: true });

    if ((await this.prisma.user.count()) === 0) {
      const email = env.ADMIN_EMAIL?.trim().toLowerCase();
      const password = env.ADMIN_PASSWORD;
      if (!email || !password) {
        this.logger.warn('No users exist and ADMIN_EMAIL / ADMIN_PASSWORD are not set; nobody can log in yet');
      } else if (password.length < 12) {
        throw new Error('ADMIN_PASSWORD must be at least 12 characters');
      } else {
        await this.prisma.user.create({ data: { email, name: 'Administrator', role: 'ADMIN', passwordHash: await hashPassword(password) } });
        this.logger.log(`Created the first admin user ${email}`);
      }
    }
  }
}
