#!/usr/bin/env node
/**
 * End-to-end smoke test: drives the real happy path through the UI in Chromium.
 *
 *   BASE_URL=http://127.0.0.1:4173 node e2e/smoke.mjs
 *
 * Needs the web app at BASE_URL with the API reachable at BASE_URL/api (vite preview proxies it), an admin
 * (ADMIN_EMAIL / ADMIN_PASSWORD) and OTP_DEV_ECHO=true on the API so one-time codes are shown on screen.
 * Every run creates its own customer, owner-driver, vehicle and order with unique names, so it can be
 * repeated against the same database. Exits 0 on success and 1 on any failure, including any browser
 * console error or any 5xx response.
 *
 * SMOKE_SCREENSHOTS=1 writes screenshots to e2e/screenshots/. HEADED=1 shows the browser.
 */
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:4173').replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'ChangeMe!12345';
const SHOTS = process.env.SMOKE_SCREENSHOTS === '1';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(HERE, 'screenshots');
const TIMEOUT = Number(process.env.SMOKE_TIMEOUT_MS ?? 20_000);

/** Playwright is installed globally on the build machine; ESM does not look there, so fall back to CommonJS resolution. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    /* not installed locally */
  }
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch {
    /* not on NODE_PATH */
  }
  try {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(path.join(globalRoot, 'playwright'));
  } catch {
    throw new Error('Playwright is not installed. Install it (npm i -g playwright) or set NODE_PATH to the global node_modules.');
  }
}

// ---- unique test data for this run ----
const stamp = Date.now();
const tag = stamp.toString(36).toUpperCase();
const last9 = String(stamp).slice(-9);
const secs = Math.floor(stamp / 1000);
const letters = (n) => String.fromCharCode(65 + (Math.floor(n / 676) % 26), 65 + (Math.floor(n / 26) % 26), 65 + (n % 26));
const data = {
  customerName: `Smoke Customer ${tag}`,
  ownerName: `Smoke Owner ${tag}`,
  ownerPhone: `9${last9}`,
  consigneePhone: `8${last9}`,
  customerPhone: `7${last9}`,
  bookingConsignee: `6${last9}`,
  regNo: `MH${String(Math.floor(secs / 175_760_000) % 100).padStart(2, '0')}${letters(Math.floor(secs / 10_000) % 17_576)}${String(secs % 10_000).padStart(4, '0')}`,
  priceRupees: 60_000,
  hireRupees: 48_000,
  marginText: '₹12,000.00',
};
const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

// ---- tiny test harness ----
const problems = [];
let currentStep = 'start';

// Refusals the flow expects and the browser logs anyway: a new number's first code check answers 400 TERMS_REQUIRED, so
// the booking app asks for the name and the terms (docs/BOOKING_API.md).
const EXPECTED_REFUSALS = [{ step: 'customer signs up in the booking app', url: '/api/v1/booking/auth/otp/verify', status: 400 }];
const expectedRefusal = (text, url) => EXPECTED_REFUSALS.some((e) => currentStep === e.step && url.includes(e.url) && text.includes(`status of ${e.status} `));

function watch(page, who) {
  page.setDefaultTimeout(TIMEOUT);
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !expectedRefusal(msg.text(), msg.location().url ?? '')) problems.push(`[${who}] console error during "${currentStep}": ${msg.text()} (${msg.location().url ?? ''})`);
  });
  page.on('pageerror', (err) => problems.push(`[${who}] uncaught exception during "${currentStep}": ${err.message}`));
  page.on('response', (res) => {
    if (res.status() >= 500) problems.push(`[${who}] HTTP ${res.status()} from ${res.request().method()} ${res.url()} during "${currentStep}"`);
  });
}

const pages = new Map();

async function step(name, fn) {
  currentStep = name;
  const started = Date.now();
  try {
    await fn();
    console.log(`  ok   ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    // Say what the screen was showing: an error banner usually explains the failure better than a timeout.
    const seen = [];
    for (const [who, page] of pages) {
      if (page.isClosed()) continue;
      const banners = await page.locator('.banner-error, .field-error, .toast-error').allInnerTexts().catch(() => []);
      if (banners.length) seen.push(`${who} screen shows: ${banners.map((b) => b.replace(/\s+/g, ' ').trim()).join(' | ')}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `FAILED-${who}.png`), fullPage: true }).catch(() => undefined);
    }
    const first = String(err?.message ?? err).split('\n')[0];
    throw new Error(`Step "${name}" failed: ${first}${seen.length ? `\n  ${seen.join('\n  ')}` : ''}`);
  }
}

async function shot(page, name, fullPage = true) {
  if (!SHOTS) return;
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function expectText(locator, expected, what) {
  await locator.first().waitFor();
  const deadline = Date.now() + TIMEOUT;
  let text = '';
  while (Date.now() < deadline) {
    text = (await locator.first().innerText()).replace(/\s+/g, ' ').trim();
    if (text.includes(expected)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${what}: expected to see "${expected}" but found "${text}"`);
}

const status = (page, testId, value) => page.locator(`[data-testid="${testId}"][data-status="${value}"]`).first().waitFor();

/** Adds one document through the "Add document" form and verifies it. */
async function addAndVerifyDoc(page, { type, number, expiresOn, classes }) {
  const form = page.getByTestId('add-document');
  await form.getByLabel('Document type').selectOption(type);
  await form.getByLabel('Document number').fill(number);
  if (expiresOn) await form.getByLabel('Expires on').fill(expiresOn);
  for (const c of classes ?? []) await form.getByLabel(c, { exact: true }).check();
  if (type === 'PERMIT') assert(await form.getByLabel('National permit').isChecked(), 'National permit should be ticked by default');
  await form.getByRole('button', { name: 'Add document' }).click();
  const row = page.getByTestId(`doc-${type}`);
  await row.waitFor();
  await row.getByRole('button', { name: 'Verify' }).click();
  await row.locator('[data-status="VERIFIED"]').waitFor();
}

/** Calls the API as the signed-in staff member, for setup the console has no screen for in this test. */
async function staffApi(ctx, auth, method, apiPath, body) {
  assert(auth, 'No staff access token seen yet; the staff login step must run first');
  const res = await ctx.request.fetch(`${BASE}/api/v1${apiPath}`, {
    method,
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  if (!res.ok()) throw new Error(`${method} ${apiPath} returned ${res.status()}: ${(await res.text()).slice(0, 300)}`);
  return res.status() === 204 ? null : res.json();
}

const listOf = (x) => (Array.isArray(x) ? x : (x?.items ?? []));

async function pickParty(page, label, name) {
  await page.getByLabel(label, { exact: true }).fill(name);
  await page.locator('.picker-item', { hasText: name }).first().click();
  await page.locator('.picked', { hasText: name }).waitFor();
}

async function main() {
  console.log(`Smoke test against ${BASE} (run ${tag})`);
  if (SHOTS) mkdirSync(SHOT_DIR, { recursive: true });
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: process.env.HEADED !== '1' });
  let tripNo = '';

  try {
    const staffCtx = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
    const staff = await staffCtx.newPage();
    pages.set('staff', staff);
    watch(staff, 'staff');
    // The console keeps its access token in memory; the booking-app setup below reuses it rather than logging in again.
    let staffAuth = '';
    staff.on('request', (req) => {
      const h = req.headers().authorization;
      if (h) staffAuth = h;
    });

    await step('staff login', async () => {
      await staff.goto(`${BASE}/`);
      await staff.waitForURL('**/login');
      await staff.getByLabel('Email').fill(ADMIN_EMAIL);
      await staff.getByLabel('Password').fill(ADMIN_PASSWORD);
      await staff.getByRole('button', { name: 'Sign in' }).click();
      await staff.getByRole('heading', { name: 'Dashboard' }).waitFor();
      await staff.getByTestId('dash-open-orders').waitFor();
      await shot(staff, '01-dashboard');
    });

    await step('create customer and activate', async () => {
      await staff.getByRole('link', { name: 'Parties', exact: true }).click();
      await staff.getByRole('tab', { name: 'Customers' }).click();
      await staff.getByRole('link', { name: 'New party' }).click();
      await staff.getByLabel('Kind').selectOption('ORG');
      await staff.getByLabel('Customer', { exact: true }).check();
      await staff.getByLabel('Name', { exact: true }).fill(data.customerName);
      await staff.getByLabel('State', { exact: true }).selectOption('27');
      await staff.getByLabel('GSTIN').fill('27AAACC1206D1ZM');
      await staff.getByRole('button', { name: 'Create party' }).click();
      await staff.waitForURL(/\/parties\/[0-9a-f-]{36}$/);
      await staff.getByRole('heading', { name: data.customerName }).waitFor();
      await staff.getByRole('button', { name: 'Activate', exact: true }).click();
      await status(staff, 'party-status', 'ACTIVE');
    });

    await step('create owner-driver with verified licence and activate', async () => {
      await staff.getByRole('link', { name: 'Parties', exact: true }).click();
      await staff.getByRole('link', { name: 'New party' }).click();
      await staff.getByLabel('Kind').selectOption('PERSON');
      await staff.getByLabel('Owner', { exact: true }).check();
      await staff.getByLabel('Driver', { exact: true }).check();
      await staff.getByLabel('Name', { exact: true }).fill(data.ownerName);
      await staff.getByLabel('Mobile number').fill(data.ownerPhone);
      await staff.getByLabel('PAN', { exact: true }).fill('ABCPD1234E');
      await staff.getByRole('button', { name: 'Create party' }).click();
      await staff.waitForURL(/\/parties\/[0-9a-f-]{36}$/);
      await addAndVerifyDoc(staff, { type: 'DRIVING_LICENCE', number: `MH12${last9}`, expiresOn: inDays(400), classes: ['HMV', 'TRANS'] });
      await staff.getByRole('button', { name: 'Activate', exact: true }).click();
      await status(staff, 'party-status', 'ACTIVE');
    });

    await step('create vehicle with six verified documents and activate', async () => {
      await staff.getByRole('link', { name: 'Vehicles', exact: true }).click();
      await staff.getByRole('link', { name: 'New vehicle' }).click();
      await staff.getByLabel('Registration number').fill(data.regNo);
      await staff.getByLabel('Vehicle type').selectOption('TRUCK_22FT');
      await pickParty(staff, 'Owner', data.ownerName);
      await staff.getByLabel('Gross vehicle weight (kg)').fill('16000');
      await staff.getByLabel('GPS fitted').check();
      await staff.getByLabel('FASTag active').check();
      await staff.getByRole('button', { name: 'Create vehicle' }).click();
      await staff.waitForURL(/\/vehicles\/[0-9a-f-]{36}$/);
      await addAndVerifyDoc(staff, { type: 'RC', number: `RC-${tag}` });
      await addAndVerifyDoc(staff, { type: 'FITNESS', number: `FIT-${tag}`, expiresOn: inDays(200) });
      await addAndVerifyDoc(staff, { type: 'INSURANCE', number: `INS-${tag}`, expiresOn: inDays(200) });
      await addAndVerifyDoc(staff, { type: 'PUC', number: `PUC-${tag}`, expiresOn: inDays(90) });
      await addAndVerifyDoc(staff, { type: 'ROAD_TAX', number: `TAX-${tag}`, expiresOn: inDays(200) });
      await addAndVerifyDoc(staff, { type: 'PERMIT', number: `NP-${tag}`, expiresOn: inDays(200) });
      await staff.getByRole('button', { name: 'Activate', exact: true }).click();
      await status(staff, 'vehicle-status', 'ACTIVE');
    });

    await step('create order with an explicit price', async () => {
      await staff.getByRole('link', { name: 'Orders', exact: true }).click();
      await staff.getByRole('link', { name: 'New order' }).click();
      await pickParty(staff, 'Customer', data.customerName);
      await staff.getByLabel('Pickup name').fill('Plant A');
      await staff.getByLabel('Pickup city').fill('Pune');
      await staff.getByLabel('Pickup address').fill('MIDC Chakan, Phase 2');
      await staff.getByLabel('Pickup state').selectOption('27');
      await staff.getByLabel('Drop name').fill('Depot B');
      await staff.getByLabel('Drop city').fill('Bengaluru');
      await staff.getByLabel('Drop address').fill('Peenya Industrial Area');
      await staff.getByLabel('Drop state').selectOption('29');
      await staff.getByLabel('Consignee mobile').fill(data.consigneePhone);
      await staff.getByLabel('Distance (km)').fill('840');
      await staff.getByLabel('Material').fill('Auto parts');
      await staff.getByLabel('Weight (kg)').fill('9000');
      await staff.getByLabel('Vehicle type').selectOption('TRUCK_22FT');
      await staff.getByLabel('Declared value (₹)').fill('40000');
      await staff.getByLabel('Price (₹)').fill(String(data.priceRupees));
      await staff.getByRole('button', { name: 'Create order' }).click();
      await staff.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
      await status(staff, 'order-status', 'OPEN');
      await expectText(staff.getByTestId('order-price'), '₹60,000.00', 'Order price');
    });

    await step('find vehicles and assign', async () => {
      await staff.getByRole('button', { name: 'Find vehicles' }).click();
      const card = staff.getByTestId(`vehicle-${data.regNo}`);
      await card.waitFor();
      await expectText(card, 'Dispatchable', 'Eligible vehicle card');
      await expectText(card, data.ownerName, 'Eligible vehicle card');
      assert((await card.getByLabel('Driver').inputValue()) !== '', 'The only candidate driver should be pre-selected');
      await card.getByLabel('Hire price (₹)').fill(String(data.hireRupees));
      await expectText(card.getByTestId('assign-margin'), `margin ${data.marginText}`, 'Margin before confirming');
      await card.scrollIntoViewIfNeeded();
      await shot(staff, '02-order-eligible-vehicles');
      await card.getByRole('button', { name: 'Assign', exact: true }).click();
      await staff.waitForURL(/\/trips\/[0-9a-f-]{36}$/);
      await status(staff, 'trip-status', 'ASSIGNED');
      tripNo = (await staff.locator('h1 .mono').first().innerText()).trim();
      assert(/^TRP\//.test(tripNo), `Unexpected trip number "${tripNo}"`);
    });

    await step('public tracking link opens without login', async () => {
      const link = await staff.getByTestId('tracking-link').inputValue();
      assert(link.startsWith(`${BASE}/track/`), `Tracking link "${link}" does not start with ${BASE}/track/`);
      const anonCtx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
      const anon = await anonCtx.newPage();
      pages.set('public', anon);
      watch(anon, 'public');
      await anon.goto(link);
      await expectText(anon.getByTestId('track-trip-no'), tripNo, 'Tracking page trip number');
      await status(anon, 'track-status', 'ASSIGNED');
      await expectText(anon.locator('.track-route'), 'Pune', 'Tracking page route');
      await expectText(anon.locator('main'), data.regNo, 'Tracking page vehicle');
      const body = await anon.locator('main').innerText();
      assert(!/₹|Sign in|Hire/i.test(body), 'Tracking page must not show prices or a login form');
      await shot(anon, '05-tracking');
      // The receiver leaves instructions for the driver from the link (L36); staff see them on the trip.
      await anon.getByTestId('track-note-text').fill('Call at the gate');
      await anon.getByTestId('track-note-save').click();
      await anon.getByText('The driver will see your instructions').waitFor({ timeout: 10_000 });
      pages.delete('public');
      await anonCtx.close();
      await staff.reload();
      await expectText(staff.getByTestId('trip-receiver-note'), 'Call at the gate', 'Receiver instructions on the trip');
    });

    // ---- driver, on a phone ----
    const driverCtx = await browser.newContext({
      viewport: { width: 360, height: 780 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      geolocation: { latitude: 18.7606, longitude: 73.8636 },
      permissions: ['geolocation'],
    });
    const driver = await driverCtx.newPage();
    pages.set('driver', driver);
    watch(driver, 'driver');

    await step('driver logs in with a one-time code', async () => {
      await driver.goto(`${BASE}/login`);
      await driver.getByRole('tab', { name: 'Driver / Supplier' }).click();
      await driver.getByLabel('Mobile number').fill(data.ownerPhone);
      await driver.getByRole('button', { name: 'Send code' }).click();
      await driver.getByLabel('Login code').waitFor();
      const dev = driver.getByTestId('dev-code');
      assert(await dev.isVisible().catch(() => false), 'No development code shown after requesting an OTP. Start the API with OTP_DEV_ECHO=true for this test.');
      const code = (await dev.innerText()).trim();
      assert(/^\d{6}$/.test(code), `Development code "${code}" is not 6 digits`);
      await driver.getByLabel('Login code').fill(code);
      await driver.getByRole('button', { name: 'Verify and sign in' }).click();
      await driver.getByRole('heading', { name: 'My trips' }).waitFor();
    });

    await step('driver sees the trip and location sharing turns on', async () => {
      const card = driver.getByTestId('current-trip');
      await expectText(card, tripNo, 'Current trip card');
      await status(driver, 'sharing-indicator', 'on');
      await card.click();
      await driver.getByTestId('driver-trip').waitFor();
      await status(driver, 'driver-trip-status', 'ASSIGNED');
      const width = await driver.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(width <= 0, `Driver trip screen scrolls sideways by ${width}px at 360px width`);
    });

    await step('driver advances the trip to unloaded', async () => {
      const moves = [
        ['AT_PICKUP', 'Reached pickup'],
        ['LOADED', 'Loaded'],
        ['IN_TRANSIT', 'Start trip'],
        ['AT_DROP', 'Reached drop'],
        ['UNLOADED', 'Unloaded'],
      ];
      for (const [to, text] of moves) {
        const button = driver.locator(`[data-testid="next-step"][data-next="${to}"]`);
        await expectText(button, text, `Primary button before ${to}`);
        await button.click();
        await status(driver, 'driver-trip-status', to);
        if (to === 'LOADED') await expectText(driver.getByTestId('driver-lr'), 'LR/', 'LR number after loading');
        // What the driver actually sees on the phone (the header, big button and tab bar are fixed to the screen).
        if (to === 'IN_TRANSIT') await shot(driver, '04-driver-trip', false);
      }
    });

    await step('driver sends the delivery code and submits the POD', async () => {
      await driver.getByRole('button', { name: 'Send delivery code to receiver' }).click();
      const dev = driver.getByTestId('pod-dev-code');
      await dev.waitFor();
      const code = (await dev.innerText()).trim();
      assert(/^\d{6}$/.test(code), `Delivery code "${code}" is not 6 digits`);
      await driver.getByLabel('Receiver name').fill('Ramesh Kumar');
      await driver.getByLabel('Delivery code (6 digits)').fill(code);
      await driver.getByRole('button', { name: 'Submit proof of delivery' }).click();
      await status(driver, 'driver-trip-status', 'POD_SUBMITTED');
      await driver.getByTestId('pod-waiting').waitFor();
      // Tracking stops the moment the trip is no longer active.
      await status(driver, 'sharing-indicator', 'off');
    });

    // Before the driver's browser closes (the gate's first run opened it after; bug 269).
    await step("the driver's route tab shows today's route, or says there is none", async () => {
      await driver.goto(`${BASE}/route`);
      await driver.getByTestId('tab-route').waitFor();
      await driver.getByTestId('no-route').or(driver.getByTestId('driver-route')).first().waitFor();
    });

    pages.delete('driver');
    await driverCtx.close();

    await step('staff approves the POD, prepares the settlement and raises the invoice', async () => {
      // Navigate inside the app (no page reload) and open the trip from the list.
      await staff.getByRole('link', { name: 'Trips', exact: true }).click();
      await staff.getByLabel('Search trips').fill(tripNo);
      await staff.getByRole('link', { name: tripNo, exact: true }).click();
      await status(staff, 'trip-status', 'POD_SUBMITTED');
      await expectText(staff.getByTestId('pod'), 'Ramesh Kumar', 'POD card');
      await expectText(staff.getByTestId('pod'), 'Confirmed by consignee code', 'POD card');
      await staff.getByRole('button', { name: 'Approve POD' }).click();
      await status(staff, 'trip-status', 'POD_VERIFIED');
      await staff.getByRole('button', { name: 'Prepare settlement' }).click();
      await status(staff, 'settlement-status', 'DRAFT');
      await expectText(staff.getByTestId('settlement'), '₹48,000.00', 'Settlement hire price');
      await staff.getByRole('button', { name: 'Raise invoice' }).click();
      await status(staff, 'invoice-status', 'ISSUED');
      await expectText(staff.getByTestId('invoice-no'), 'INV/', 'Invoice number');
    });

    await step('trip page shows the final statuses, the journey and the margin', async () => {
      await status(staff, 'trip-status', 'POD_VERIFIED');
      await status(staff, 'settlement-status', 'DRAFT');
      await status(staff, 'invoice-status', 'ISSUED');
      await expectText(staff.getByTestId('customer-price'), '₹60,000.00', 'Customer price');
      await expectText(staff.getByTestId('hire-price'), '₹48,000.00', 'Hire price');
      await expectText(staff.getByTestId('pnl-margin'), data.marginText, 'P&L margin');
      const timeline = staff.getByTestId('timeline');
      for (const s of ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED', 'POD_VERIFIED']) {
        assert((await timeline.locator(`[data-status="${s}"]`).count()) >= 1, `Timeline is missing the ${s} step`);
      }
      await expectText(staff.getByTestId('lr-number'), 'LR/', 'LR number on the trip page');
      await expectText(staff.locator('.card', { hasText: 'Last location' }).first(), 'Open in maps', 'Last location from the driver app');
      await shot(staff, '03-trip-detail');
    });

    // Leave the database tidy for the next run: a suspended vehicle is never offered for new orders.
    await step('suspend the test vehicle; the owner-driver is offered a deactivation notice instead', async () => {
      const suspend = async (testId) => {
        await staff.getByRole('button', { name: 'Suspend', exact: true }).click();
        await staff.getByRole('dialog').getByRole('button', { name: 'Suspend', exact: true }).click();
        await status(staff, testId, 'SUSPENDED');
      };
      await staff.getByRole('link', { name: data.regNo, exact: true }).first().click();
      await staff.waitForURL(/\/vehicles\/[0-9a-f-]{36}$/);
      await suspend('vehicle-status');
      await staff.getByRole('link', { name: data.ownerName, exact: true }).first().click();
      await staff.waitForURL(/\/parties\/[0-9a-f-]{36}$/);
      // A platform driver is stopped only by a notice on a listed ground (PRD GIG-2), so there is no plain Suspend.
      await staff.getByRole('heading', { name: 'Deactivation notices' }).waitFor();
      assert((await staff.getByRole('button', { name: 'Suspend', exact: true }).count()) === 0, 'A driver must not be offered a plain suspension');
    });

    // ---- the customer booking app (task L10) ----
    await step('booking app is opened for Bengaluru', async () => {
      const call = (method, p, body) => staffApi(staffCtx, staffAuth, method, p, body);
      await call('PUT', '/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } });
      await call('PUT', '/settings/channels', { value: { bookingEnabled: true } });
      // The smoke database is kept between runs, so the city, its zone and the fare rule are made only once.
      let city = listOf(await call('GET', '/cities')).find((c) => c.code === 'bengaluru');
      if (!city) city = await call('POST', '/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 });
      if (!listOf(await call('GET', `/cities/${city.id}/zones`)).length) await call('POST', `/cities/${city.id}/zones`, { name: 'Urban', pincodes: ['560'] });
      const rules = listOf(await call('GET', '/fare-rules'));
      const live = rules.some((r) => r.cityId === city.id && r.vehicleType === 'TATA_ACE' && r.serviceType === 'CITY_ON_DEMAND' && (!r.validTo || new Date(r.validTo) > new Date()));
      if (!live) {
        await call('POST', '/fare-rules', {
          cityId: city.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00,
          perMinPaise: 2_00, minFarePaise: 300_00, helperPaise: 200_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00,
          validFrom: new Date(Date.now() - 86_400_000).toISOString(),
        });
      }
    });

    // ---- stores and hubs (task L27) ----
    await step('staff add a store with a delivery slot for the customer and create an order that ships from it in that slot', async () => {
      await staff.goto(`${BASE}/hubs`);
      await staff.getByRole('button', { name: 'Add hub' }).click();
      await pickParty(staff, 'Owner', data.customerName);
      await staff.getByLabel('Hub code', { exact: true }).fill('MAIN');
      await staff.getByLabel('Name', { exact: true }).fill('Hebbal store');
      await staff.getByLabel('Address', { exact: true }).fill('12 Bellary Road, Hebbal');
      await staff.getByLabel('PIN code', { exact: true }).fill('560024');
      await staff.getByLabel('Latitude', { exact: true }).fill('13.04');
      await staff.getByLabel('Longitude', { exact: true }).fill('77.59');
      await staff.getByRole('button', { name: 'Add hub', exact: true }).last().click();
      await staff.getByText('Hub MAIN added in Bengaluru').waitFor();
      await staff.locator('td.mono', { hasText: 'MAIN' }).first().waitFor();

      // A delivery slot all day the day after tomorrow (IST), so the order's reporting time, tomorrow, is before its end.
      const slotDay = new Date(Date.now() + 2 * 86_400_000 + 5.5 * 3_600_000);
      const weekday = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][slotDay.getUTCDay()];
      await staff.locator('tr', { hasText: 'MAIN' }).getByRole('button', { name: 'Slots' }).click();
      const slotsCard = staff.getByTestId('hub-slots');
      await slotsCard.getByLabel('Weekday').selectOption(weekday);
      await slotsCard.getByLabel('From', { exact: true }).fill('00:00');
      await slotsCard.getByLabel('To', { exact: true }).fill('24:00');
      await slotsCard.getByLabel('Orders it takes').fill('5');
      await slotsCard.getByLabel('Cut-off (minutes before)').fill('60');
      await slotsCard.getByRole('button', { name: 'Add slot' }).click();
      await slotsCard.locator('td.mono', { hasText: '00:00–24:00' }).first().waitFor();

      await staff.goto(`${BASE}/orders/new`);
      await pickParty(staff, 'Customer', data.customerName);
      await staff.getByLabel('Ship from').selectOption('MAIN');
      await staff.getByText('From Hebbal store').waitFor();
      await staff.getByLabel('Delivery slot').selectOption({ index: 1 });
      await staff.getByLabel('Drop name').fill('Depot B');
      await staff.getByLabel('Drop city').fill('Pune');
      await staff.getByLabel('Drop address').fill('MIDC Chakan, Phase 2');
      await staff.getByLabel('Drop state').selectOption('27');
      await staff.getByLabel('Distance (km)').fill('840');
      await staff.getByLabel('Material').fill('Groceries');
      await staff.getByLabel('Weight (kg)').fill('500');
      await staff.getByLabel('Volume (litres)').fill('800');
      await staff.getByLabel('Vehicle type').selectOption('TATA_ACE');
      await staff.getByLabel('Price (₹)').fill('25000');
      await staff.getByRole('button', { name: 'Create order' }).click();
      await staff.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
      await expectText(staff.getByTestId('order-hub'), 'MAIN', 'Order hub');
      await expectText(staff.getByTestId('order-slot'), '00:00–24:00', 'Order delivery slot');
    });

    await step('staff plan a route at the store for the slot day and put the order on it', async () => {
      const orderUrl = staff.url();
      const routeDay = new Date(Date.now() + 2 * 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10);
      await staff.goto(`${BASE}/routes`);
      const form = staff.getByTestId('new-route');
      await form.getByLabel('Hub').selectOption({ label: 'MAIN · Hebbal store' });
      await form.getByLabel('Day').fill(routeDay);
      await form.getByRole('button', { name: 'Plan route' }).click();
      await staff.waitForURL(/\/routes\/[0-9a-f-]{36}$/);
      const add = staff.getByTestId('route-add-orders');
      await add.locator('tr', { hasText: 'Depot B, Pune' }).getByRole('checkbox').check();
      await add.getByRole('button', { name: /to the route/ }).click();
      await staff.getByTestId('route-stop').nth(1).waitFor();
      await expectText(staff.getByTestId('stop-status').first(), 'Planned', 'Stop status');
      await expectText(staff.getByTestId('route-load'), 'kg on board', 'Route load');
      await expectText(staff.getByTestId('route-load'), '800 litres', 'Route load in litres');
      // One label per parcel, with its barcode, to print and stick on (L31).
      const routeUrl = staff.url();
      await staff.getByTestId('route-stop').nth(1).getByRole('link', { name: 'Labels' }).click();
      await staff.getByTestId('labels-make').click();
      await staff.getByTestId('parcel-label').first().waitFor();
      assert((await staff.locator('[data-testid="parcel-label"] svg.barcode rect').count()) > 20, 'Parcel label has no barcode');
      await staff.goto(routeUrl);
      await expectText(staff.getByTestId('stop-parcels').first(), 'loaded', 'Stop parcels');
      await staff.goto(orderUrl);
      await expectText(staff.getByTestId('order-route'), 'RUT/', 'Order route');
      // The day's board lists the route; the planner page opens with the fleet form.
      await staff.goto(`${BASE}/routes/board?date=${routeDay}`);
      await expectText(staff.getByTestId('board-route').first(), 'RUT/', 'Route board');
      await expectText(staff.getByTestId('board-punctuality').first(), 'Not assigned', 'Route board punctuality');
      await staff.goto(`${BASE}/routes/plan`);
      await staff.getByTestId('plan-fleet').getByLabel('Payload (kg)').first().waitFor();
      await staff.getByTestId('plan-fleet').getByLabel('Vehicle type').first().selectOption('TATA_ACE');
      // The city's goods-vehicle entry rules: Bengaluru's heavy-vehicle ban, each rule to verify (added once).
      await staff.goto(`${BASE}/cities`);
      await staff.getByRole('link', { name: 'Bengaluru', exact: true }).click();
      await staff.getByTestId('entry-rules-pack').click();
      await expectText(staff.getByTestId('entry-rule').first(), 'Heavy goods vehicles', 'Entry rules');
      await expectText(staff.getByTestId('entry-rule').first(), 'to verify', 'Entry rule to verify');
    });

    await step("staff open the driver shifts and the delivery cost report", async () => {
      // Employed drivers' shifts at hubs, and what routes cost per merchant (L32).
      await staff.goto(`${BASE}/shifts`);
      await staff.getByTestId('shift-add').waitFor();
      await staff.getByTestId('shifts').waitFor();
      await staff.goto(`${BASE}/reports/delivery-cost`);
      await expectText(staff.getByTestId('delivery-cost-total'), '₹', 'Delivery cost total');
    });

    await step("staff open the order sheet upload and a platform's webhooks", async () => {
      // A day's orders from a sheet, and where a platform's status events go (L33).
      await staff.goto(`${BASE}/orders`);
      await staff.getByTestId('orders-upload').click();
      await staff.getByTestId('sheet-file').waitFor();
      await staff.getByTestId('sheet-check').click();
      await staff.getByText('Choose the customer the orders are for').waitFor();
      await staff.goto(`${BASE}/admin/api-clients`);
      await staff.getByRole('heading', { name: 'API clients' }).waitFor();
    });

    await step("a store's checkout page shows the store's slots and holds the one the shopper picks", async () => {
      // The checkout slot picker (L34): issued in the console, pasted on the store's own site, run in a shopper's browser.
      const call = (method, p, body) => staffApi(staffCtx, staffAuth, method, p, body);
      // The store's own site, served from this machine on another origin. A page Playwright fulfils itself has no
      // address, and Chromium's local network access rules then refuse its requests to the loopback smoke API.
      let checkoutHtml = '';
      const shopServer = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(checkoutHtml);
      });
      await new Promise((resolve) => shopServer.listen(0, '127.0.0.1', resolve));
      shopServer.unref();
      const SHOP = `http://127.0.0.1:${shopServer.address().port}`;
      await call('PUT', '/settings/channels', { value: { apiEnabled: true } });
      const customer = listOf(await call('GET', `/parties?role=CUSTOMER&q=${encodeURIComponent(data.customerName)}`)).find((p) => p.name === data.customerName);
      assert(customer, 'The smoke customer was not found');
      const clientName = `Smoke store ${tag}`;
      await call('POST', '/api-clients', { name: clientName, customerId: customer.id });
      await staff.goto(`${BASE}/admin/api-clients`);
      const card = staff.locator('.card', { hasText: clientName }).first();
      const picker = card.getByTestId('embed-picker');
      await picker.getByTestId('embed-sites-input').fill(SHOP);
      await picker.getByTestId('embed-sites-save').click();
      await staff.getByText('Sites saved').waitFor();
      await picker.getByTestId('embed-issue').click();
      const snippet = picker.getByTestId('embed-snippet');
      await snippet.waitFor();
      const code = (await snippet.inputValue()).replace('data-lms-slot-picker ', 'data-lms-slot-picker data-hub-code="MAIN" ');
      assert(code.includes('/api/v1/embed/slot-picker.js'), `The picker code does not load the script: ${code}`);

      checkoutHtml = `<!doctype html><title>Checkout</title><h1>Checkout</h1>${code}`;
      const shopCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      try {
        const shop = await shopCtx.newPage();
        await shop.goto(`${SHOP}/checkout`);
        const slot = shop.locator('button.slot').first();
        await slot.waitFor({ timeout: TIMEOUT });
        await slot.click();
        await shop.waitForFunction(() => document.querySelector('#delivery-hold')?.value.length > 0, null, { timeout: TIMEOUT });
        assert((await slot.getAttribute('aria-pressed')) === 'true', 'The chosen slot is not shown as chosen');
        const hub = await shop.locator('#delivery-hub').inputValue();
        assert(hub === 'MAIN', `The picker did not write the slot's hub for the order: "${hub}"`);
      } finally {
        await shopCtx.close();
        shopServer.close();
      }
    });

    await step('staff open cash on delivery: what is owed to merchants and the statements', async () => {
      // The goods' value drivers take at the drops, paid on to merchants by statement (L35).
      await staff.goto(`${BASE}/finance/cod`);
      await staff.getByRole('heading', { name: 'Cash on delivery' }).waitFor();
      await staff.getByTestId('cod-due').waitFor();
      await staff.getByTestId('cod-remittances').waitFor();
    });

    await step('staff open the delivery report: on time by slot, drops per route, cost per drop (L37)', async () => {
      await staff.goto(`${BASE}/reports/deliveries`);
      await staff.getByRole('heading', { name: 'Delivery report' }).waitFor();
      await staff.getByTestId('report-totals').waitFor();
    });

    // The trip and its details, as a customer types them; `beforeDetails` runs once the price is shown.
    async function fillTrip(page, beforeDetails) {
      await page.getByTestId('book-pickup-input').fill('13.0285, 77.5197');
      await page.getByTestId('book-pickup-set').waitFor();
      await page.getByTestId('book-pickup-pin').fill('560058');
      await page.getByTestId('book-drop-input').fill('13.0035, 77.5709');
      await page.getByTestId('book-drop-set').waitFor();
      await page.getByTestId('book-drop-pin').fill('560003');
      await page.getByTestId('book-when-NOW').check();
      await page.getByTestId('vehicle-TATA_ACE').click();
      await page.getByTestId('book-weight').fill('300');
      await page.getByTestId('book-get-price').click();
      await page.getByTestId('book-quote').waitFor();
      const total = (await page.getByTestId('book-total').innerText()).trim();
  assert(/₹\s?[\d,]+/.test(total), `The quote shows no price: "${total}"`);
      await beforeDetails();
      await page.getByTestId('book-pickup-name').fill('Asha');
      await page.getByTestId('book-pickup-address').fill('12, 2nd Stage, Peenya');
      await page.getByTestId('book-drop-name').fill('Ravi');
      await page.getByTestId('book-drop-address').fill('4, Sampige Road, Malleswaram');
      await page.getByTestId('book-consignee').fill(data.bookingConsignee);
      await page.getByTestId('book-material').fill('Household goods');
      await page.getByTestId('book-restricted').waitFor();
  assert(!(await page.getByTestId('book-accept-goods').isChecked()), 'The restricted-goods box must not be ticked for the customer');
      await page.getByTestId('book-accept-goods').check();
    }

    const custCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const cust = await custCtx.newPage();
    pages.set('customer', cust);
    watch(cust, 'customer');

    await step('customer signs up in the booking app', async () => {
      await cust.goto(`${BASE}/book`);
      await cust.getByTestId('book-phone').fill(data.customerPhone);
      await cust.getByTestId('book-submit').click();
      await cust.getByTestId('book-code').waitFor();
      const dev = cust.getByTestId('book-dev-code');
      assert(await dev.isVisible().catch(() => false), 'No development code shown in the booking app. Start the API with OTP_DEV_ECHO=true for this test.');
      await cust.getByTestId('book-code').fill((await dev.innerText()).trim());
      await cust.getByTestId('book-submit').click();
      // A new number is asked for a name and the terms; the box is never ticked for the customer.
      await cust.getByTestId('book-name').fill(`Smoke Booker ${tag}`);
      assert(!(await cust.getByTestId('book-accept-terms').isChecked()), 'The terms box must not be ticked for the customer');
      await cust.getByTestId('book-accept-terms').check();
      await cust.getByTestId('book-submit').click();
      await cust.getByTestId('book-get-price').waitFor();
      await shot(cust, '20-book-new');
    });

    let bookingNo = '';
    await step('customer gets a price and books a vehicle', async () => {
      await fillTrip(cust, () => undefined);
      await cust.getByTestId('book-confirm').click();
      await cust.getByTestId('book-detail').waitFor();
      await cust.waitForURL(/\/book\/bookings\/[0-9a-f-]{36}$/);
      bookingNo = (await cust.locator('[data-testid="book-detail"] h1').first().innerText()).trim();
      const width = await cust.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(width <= 0, `Booking screen scrolls sideways by ${width}px at 390px width`);
      await shot(cust, '21-book-detail');
    });

    await step('customer sees the booking in the list and cancels it free', async () => {
      await cust.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'My bookings', exact: true }).click();
      if (bookingNo) await expectText(cust.getByTestId('book-order'), bookingNo, 'Booking list');
      await cust.getByTestId('book-order').first().click();
      await cust.getByTestId('book-cancel').click();
      await cust.getByTestId('book-cancel-confirm').click();
      await status(cust, 'book-status', 'CANCELLED');
    });

    await step('customer pays a booking online through the test aggregator, cancels it and sees the refund', async () => {
      const call = (method, p, body) => staffApi(staffCtx, staffAuth, method, p, body);
      await call('PUT', '/payment-gateways/mock', { enabled: true, config: {}, webhookSecret: 'smoke-webhook-secret' });
      await call('PUT', '/settings/payments', { value: { onlineBooking: true, payWithinMinutes: 15 } });
      try {
        await cust.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Book', exact: true }).click();
        await fillTrip(cust, async () => {
          await cust.getByTestId('book-pay-choice').waitFor();
          await cust.getByTestId('book-pay-online').check();
        });
        await cust.getByTestId('book-confirm').click();
        await cust.waitForURL(/\/book\/test-pay\/mord_/);
        await cust.getByTestId('book-test-pay').waitFor();
        await shot(cust, '23-book-test-pay');
        await cust.getByTestId('book-test-pay-ok').click();
        await cust.waitForURL(/\/book\/bookings\/[0-9a-f-]{36}$/);
        await cust.locator('[data-testid="book-payment"][data-state="PAID"]').waitFor();
        const orderId = cust.url().split('/').pop();
        await cust.getByTestId('book-cancel').click();
        await cust.getByTestId('book-cancel-confirm').click();
        await status(cust, 'book-status', 'CANCELLED');
        await cust.getByTestId('book-refunds').waitFor();
        await shot(cust, '24-book-refund');
        await staff.goto(`${BASE}/orders/${orderId}`);
        await expectText(staff.getByTestId('order-payments'), 'Paid', 'Order payments card');
        await expectText(staff.getByTestId('order-payments'), 'Pending', 'Order payments card refund');
      } finally {
        await call('PUT', '/settings/payments', { value: { onlineBooking: false, payWithinMinutes: 15 } });
      }
    });

    let ticketNo = '';
    await step('customer asks for help about the booking', async () => {
      await cust.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Help', exact: true }).click();
      await cust.getByTestId('ticket-category').selectOption('FARE_DISPUTE');
      await cust.locator('[data-testid="ticket-order"] option').nth(1).waitFor({ state: 'attached' });
      await cust.getByTestId('ticket-order').selectOption({ index: 1 });
      await cust.getByTestId('ticket-description').fill(`Smoke ${tag}: I was charged twice for this booking`);
      await cust.getByTestId('ticket-submit').click();
      await cust.getByTestId('ticket-detail').waitFor();
      ticketNo = (await cust.locator('[data-testid="ticket-detail"] h1').first().innerText()).trim();
      assert(ticketNo, 'The new ticket shows no number');
    });

    await step('staff acknowledge and answer the ticket on the help desk', async () => {
      await staff.getByRole('link', { name: 'Help desk', exact: true }).click();
      await staff.getByRole('heading', { name: 'Help desk' }).waitFor();
      await staff.getByRole('link', { name: ticketNo, exact: true }).click();
      await staff.waitForURL(/\/helpdesk\/[0-9a-f-]{36}$/);
      await staff.getByTestId('ticket-ack').click();
      await status(staff, 'ticket-status', 'ACKNOWLEDGED');
      await staff.getByLabel('Reply to the customer').fill(`Smoke ${tag}: refund on its way`);
      await staff.getByTestId('ticket-reply').click();
      await expectText(staff.getByTestId('ticket-thread'), 'refund on its way', 'Help desk conversation');
      await shot(staff, '22-helpdesk-ticket');
    });

    await step('customer sees the answer', async () => {
      await cust.reload();
      await expectText(cust.getByTestId('ticket-detail'), 'refund on its way', 'Customer ticket');
    });

    await step('customer signs out', async () => {
      await cust.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Account', exact: true }).click();
      await cust.getByTestId('book-sign-out').click();
      await cust.getByTestId('book-phone').waitFor();
    });
    await custCtx.close();
    pages.delete('customer');

    await step('staff logs out', async () => {
      await staff.getByRole('button', { name: 'Log out' }).click();
      await staff.waitForURL('**/login');
    });

    currentStep = 'final checks';
    await staffCtx.close();
  } finally {
    await browser.close();
  }

  if (problems.length) {
    throw new Error(`The flow completed but the browser reported ${problems.length} problem(s):\n  ${[...new Set(problems)].join('\n  ')}`);
  }
}

main().then(
  () => {
    console.log('SMOKE PASSED');
    process.exit(0);
  },
  (err) => {
    console.error(`\nSMOKE FAILED\n${err?.message ?? err}`);
    if (problems.length && !String(err?.message).includes('browser reported')) console.error(`Browser problems seen:\n  ${[...new Set(problems)].join('\n  ')}`);
    process.exit(1);
  },
);
