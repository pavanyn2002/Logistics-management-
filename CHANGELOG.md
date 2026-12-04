# Changelog

Versions follow `docs/RELEASES.md`. Each release lists its migrations and anything an install must do.

## v0.1.0 (not yet tagged)

The first release for a pilot install: one client, Bengaluru first.

**Operations**
- Orders, trips, the trip state machine, consignment notes, proof of delivery, supplier settlements with TDS, invoices
  and receipts on a balanced ledger.
- Order channels (console, platform API, booking app) and service types (intercity FTL, city on-demand, city
  scheduled) (L1, L1b).
- Cities, serviceable zones and the vehicle catalogue (L3).
- The fare engine with stored quotes, driver earning rules, tax modes and TDS thresholds (L4).
- The customer booking API, cash orders and driver cash-in-hand (L5).
- Driver presence and live positions (L6); auto-dispatch with atomic acceptance (L7); live updates over server-sent
  events (L8).
- Third-party carriers: a test carrier and the Borzo adapter (L9).
- Messaging through a generic gateway, with retries, WhatsApp-to-SMS fallback and web push (L15); masked calling
  through a virtual number (L15b). Both have test providers until the client's accounts arrive.
- Languages for messages, consent texts and the driver and tracking screens (L20).
- Trip safeguards: pickup code, arrival check, preset messages, failed delivery and drop change (L21).
- Booking rules: cancellation fees and credits, liability, declared goods, duplicates and pass-through charges (L22).
- The customer help desk and damage claims (L23).

**Apps**
- The staff console, including the screens for all of the above (L11).
- The customer booking web app at `/book` in English, Hindi and Kannada, with per-install branding (L10).
- The native driver app (L24).
- The install kit: a profile file applied through the API (`deploy/configure.sh`), `upgrade.sh`, `rollback.sh`, and
  the release in `/health` (L19).

**Not in this release:** online payments (L16), maps and routing (L17), Porter (L18), queued next jobs (L25), demo
mode (L26) and outbound webhooks (L2, on hold).

**Install:** follow `docs/INSTALL.md`.
