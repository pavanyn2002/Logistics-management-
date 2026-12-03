# Selling alone or as a bundle

Three products, each installable and sellable on its own (owner, 2 December 2026):

| Product | Repository | Sold alone as |
|---|---|---|
| Logistics platform | this one | Transport operations and booking for one company: own drivers, agencies, carriers; orders from a console, customer booking and platform APIs |
| Materials marketplace | `materials-commerce-platform` (published cut) | Building-materials marketplace with the carrier its buyer procures |
| Projects platform | `project-execution-platform` (published cut) | Construction project execution |

## The bundle

| Buyer wants | Ship |
|---|---|
| Logistics only | This platform. Any e-commerce site connects through the platform API (`docs/PLATFORM_API.md`) |
| Materials only | `materials-commerce-platform` as published |
| Materials with own logistics | `materials-commerce-platform-logistics` (the bundle fork) and an install of this platform |
| All three | The projects platform, the bundle fork and this platform |

**How they connect.** Projects buys through the materials marketplace. The materials marketplace
books delivery through its `LogisticsProvider` port; in the bundle fork that port's adapter
`logistics_platform` calls this platform's API (`docs/design/logistics-platform.md` in the fork).
Logistics knows the marketplace only as one API client tied to one customer account.

**Why a fork.** The materials and projects repositories are generated from a larger codebase by a
cut, so a change made directly in them is lost at the next cut. The fork
(`github.com/pavanyn2002/materials-commerce-platform-logistics`, private) starts from the published
materials platform, adds only the adapter, its tests and two documents, and takes the published
product's later changes by merge from its `upstream` remote (`FORK.md` there).

## Setting up a bundle install

On the logistics install (admin):

1. Settings: `channels.apiEnabled` on; the service type the deliveries use on (`serviceTypes.cityScheduled`
   for same-day city delivery). Then the city (`POST /cities`: code, name, GST state code) and its zones
   (`POST /cities/:id/zones`: PIN codes or prefixes such as `560`, a map shape, or both; see `PLATFORM_API.md`).
2. A customer account for the marketplace, active, with a rate card: one per-trip rate per vehicle
   type for the city (three-wheeler, Tata Ace, pickup, truck as the client sells them).
3. An API client for that customer and a key (`docs/PLATFORM_API.md` "Getting access").

On the materials install (operator console, provider instances):

4. A `logistics` instance with adapter `logistics_platform`, `baseUrl` = the logistics install's
   `https://…/api/v1`, and the key in the secret `LOGISTICS_PLATFORM_API_KEY`. Run its connection
   test, then put it in force.

Updates reach the marketplace by polling until this platform's status webhooks (L2) are configured
for it.
