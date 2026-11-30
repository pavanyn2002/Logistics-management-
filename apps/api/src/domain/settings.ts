/** Business parameters that change by notification, kept in the Setting table so no release is needed to change them. */
export interface AppSettings {
  company: { name: string; gstin: string; stateCode: string; address: string; carrierRegistrationNo: string };
  gst: { forwardRateBps: number };
  tds: { individualBps: number; otherBps: number; noPanBps: number };
  eway: { thresholdRupees: number; kmPerDay: number; odcKmPerDay: number; expiryAlertHours: number };
  cash: { dailyCapPaise: number };
  alerts: { documentExpiryDays: number[]; staleTrackingMinutes: number };
}

export const DEFAULT_SETTINGS: AppSettings = {
  company: { name: 'Your Transport Company', gstin: '', stateCode: '27', address: '', carrierRegistrationNo: '' },
  gst: { forwardRateBps: 500 },
  tds: { individualBps: 100, otherBps: 200, noPanBps: 2000 },
  eway: { thresholdRupees: 50_000, kmPerDay: 200, odcKmPerDay: 20, expiryAlertHours: 8 },
  cash: { dailyCapPaise: 35_000_00 },
  alerts: { documentExpiryDays: [30, 15, 7, 1], staleTrackingMinutes: 60 },
};
