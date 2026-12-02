/** Business parameters that change by notification, kept in the Setting table so no release is needed to change them. */
export interface AppSettings {
  company: { name: string; gstin: string; stateCode: string; address: string; carrierRegistrationNo: string; controlRoomPhone: string };
  gst: { forwardRateBps: number };
  tds: { individualBps: number; otherBps: number; noPanBps: number };
  eway: { thresholdRupees: number; kmPerDay: number; odcKmPerDay: number; expiryAlertHours: number };
  cash: { dailyCapPaise: number };
  alerts: { documentExpiryDays: number[]; staleTrackingMinutes: number };
  /** How far from the pickup or drop point a driver may be when marking arrival before it is flagged. */
  tracking: { geofenceRadiusM: number };
  /** Waiting time allowed at each end before detention becomes billable. Set these from your contracts. */
  detention: { freeHoursPickup: number; freeHoursDrop: number };
  notifications: { milestones: boolean; expiryReminders: boolean };
  /** Which order channels accept new orders (PRD CHN-1). Booking and upload take effect when those channels are built. */
  channels: { consoleEnabled: boolean; apiEnabled: boolean; bookingEnabled: boolean; uploadEnabled: boolean };
  /** Which service types this install sells (PRD SVC-1). */
  serviceTypes: { intercityFtl: boolean; cityOnDemand: boolean; cityScheduled: boolean };
  /**
   * Interim single-city service area for PIN-code quotes from platforms, until cities and zones (task L3) replace it.
   * A PIN code is served when it starts with one of the prefixes (for example 560 for Bengaluru). Empty = nowhere.
   */
  serviceArea: { city: string; stateCode: string; pincodePrefixes: number[]; transitDays: number };
}

export const DEFAULT_SETTINGS: AppSettings = {
  company: { name: 'Your Transport Company', gstin: '', stateCode: '27', address: '', carrierRegistrationNo: '', controlRoomPhone: '' },
  gst: { forwardRateBps: 500 },
  tds: { individualBps: 100, otherBps: 200, noPanBps: 2000 },
  eway: { thresholdRupees: 50_000, kmPerDay: 200, odcKmPerDay: 20, expiryAlertHours: 8 },
  cash: { dailyCapPaise: 35_000_00 },
  alerts: { documentExpiryDays: [30, 15, 7, 1], staleTrackingMinutes: 60 },
  tracking: { geofenceRadiusM: 2000 },
  detention: { freeHoursPickup: 12, freeHoursDrop: 12 },
  notifications: { milestones: true, expiryReminders: true },
  channels: { consoleEnabled: true, apiEnabled: false, bookingEnabled: false, uploadEnabled: false },
  serviceTypes: { intercityFtl: true, cityOnDemand: false, cityScheduled: false },
  serviceArea: { city: '', stateCode: '', pincodePrefixes: [], transitDays: 1 },
};
