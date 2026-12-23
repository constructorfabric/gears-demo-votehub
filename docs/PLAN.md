# VoteHub — Project Plan

VoteHub is the demo application for
[gears-rust#6713 — Demo application for Platform v1.0](https://github.com/constructorfabric/gears-rust/issues/6713):
a multi-tenant service where organizations (universities) run elections and polls and
their people vote, built on [Gears Platform 1.0](https://github.com/constructorfabric/gears-rust/issues/5448).
This plan sets the order of work, the deliverables of each phase, and what "done" means
for each. It is a living document: tick a box (`[x]`) when its item is done, and only
then.

## Status

The issue's checklist ([gears-rust#6713](https://github.com/constructorfabric/gears-rust/issues/6713)):

- [x] **scenario** — specified in PRD §0 and DESIGN §1; `testing/e2e/scenario.py` plays it (phase 8)
- [ ] **backend** — phases 4, 5, 7
- [ ] **frontend — user interface** — phases 6, 8
- [ ] **frontend — admin panel** (Vote Admin + Product admin) — phases 6, 8

Phases (a phase is ticked when every item in its section below is ticked):

- [x] 0 — Repository bootstrap: workspace, tooling, CI, desktop launcher skeleton
- [ ] 1 — Product requirements: [`docs/PRD.md`](PRD.md) (revision 2: body rewritten, questions decided; maintainer review pending)
- [ ] 2 — Design and decisions: [`docs/DESIGN.md`](DESIGN.md), [`docs/ADR/`](ADR/README.md) 0001–0020 (revision 2 after a consistency review; maintainer approval and ADR acceptance pending)
- [x] 3 — Architecture guides: [`docs/arch/`](arch/README.md)
- [ ] 4 — Platform gears (crates.io): `docs/arch/gears.md` §1, `Gears.toml`, [`docs/PLATFORM-GAPS.md`](PLATFORM-GAPS.md) (29 gears linked; RBAC, OAGW, Flight Control, CredStore's Vault plugin and the maintainers' review open)
- [x] 5 — VoteHub gear contracts: `docs/arch/gears.md` §2, SDK crates, [`docs/api/openapi.json`](api/openapi.json) (stubs answer `501` after their PEP call)
- [x] 6 — Mock UI with real sign-in, tenants, users, groups: `apps/web`, Keycloak + AM wiring, `vh-onboarding`, `vh-access`, `vh-licensing`
- [x] 7 — Business gears: methods, Election Manager, Ballot Box, Results Engine, live updates in the browser, Notification Manager, Product Admin; their screens are live
- [ ] 8 — Integration, demo and hardening: scenario e2e, recovery demo, load and leak tests, presenter guide, Helm on Kubernetes (open: gears out of process and replica failover, blocked upstream)
- [ ] 9 — Production frontend: `apps/web`, grown out of the mock UI (open: acceptance of ADR-0020; the audit screens, blocked upstream)

---

## Product in one page

* **Tenant = organization.** Universities are top-level tenants (accounts); faculties
  are managed sub-tenants. Users are managed by Account Management and sign in through
  Keycloak: self-registration with email confirmation, forgot password, GitHub/Google
  social login, invitations, and import of members from GitHub.
* **User groups** live in Resource Group; elections are **sent to groups**.
* **Charts are live**: votes flow Ballot Box → Event Broker → Results Engine → Event
  Broker → browser (SSE); all topics and event types are GTS types in Types Registry.
* **Two deployment shapes**: desktop (one command, offline) and cloud (Kubernetes, Helm).
* **Elections, polls and surveys** are one model with a kind, which chooses words and
  defaults ([ADR-0019](ADR/0019-elections-polls-and-surveys-one-model.md)). They have questions (single choice, multiple choice, rating), a voting window,
  eligible groups (frozen at opening), a quorum rule, and open or secret ballots.
* **Voters** vote once; turnout is live; after close the totals are reconciled and a
  manager releases the results, which also go to webhooks.
* **Licensing** limits voters per election and active elections and gates secret ballots.
* **Product administrators** in the root tenant manage everything from a Django-admin-like
  panel.

### Four control panels (one SPA, role-gated areas)

| Panel | Issue interface | Route | Who |
|-------|-----------------|-------|-----|
| Voting panel | User interface | `/vote/:electionId` | eligible voters |
| User panel | User interface | `/me` | everyone signed in |
| Vote Admin panel | Vote Admin interface | `/admin` | tenant admins, election managers, observers, auditors |
| Product Admin panel | Product admin interface | `/product` | `product_admin`, `product_support` in the root tenant |

### Licensing tiers

| | **Show of Hands** (free) | **Town Hall** | **Referendum** |
|---|---|---|---|
| Voters per election | 25 | 200 | 10,000 |
| Active elections (account) | 1 | 2 | 10 |
| Secret ballots | — | ✓ | ✓ |
| Price (illustrative, no payment; PRD D1) | $0 | $49 / month | $299 / month |

Plan ids: `show_of_hands`, `town_hall`, `referendum`.

---

## Phase 0 — Repository bootstrap

```
apps/
  votehub-server/        embedded server: platform gears + VoteHub gears in one process
  web/                   web UI: React + Vite + TypeScript + Tailwind + shadcn/ui; its mock
                         mode works without a server
gears/                   VoteHub gears: access, elections, ballot-box, results, notifications,
                         methods, onboarding, licensing, product-admin
libs/                    vh-gear-support: what the gears share
config/                  dev.yaml, e2e.yaml, demo.yaml, docker.yaml, demo-data.json
deploy/
  compose/               desktop launcher: postgres, keycloak (realm import), openbao,
                         mailpit + http receiver, server, web
  docker/                images of the server and the web UI
  helm/                  Helm chart of the same services for Kubernetes
docs/                    PRD.md, DESIGN.md, PLAN.md, DEMO.md, PLATFORM-GAPS.md, ADR/, arch/, api/
testing/e2e/             checks over the REST API; browser tests are in apps/web/e2e
tools/                   git hooks and check scripts
Gears.toml, Cargo.toml, Makefile, votehub.mk, .gears-dna/gears.mk, AGENTS.md, CLAUDE.md
```

Tasks:

- [x] `AGENTS.md`: commit rules (sign-off, message format, no AI-tool attribution) and GTS
      identifier rules (`gts.vh.votehub.*`, platform base types); `CLAUDE.md` points to it
- [x] `.gitignore` (reference checkouts, secrets, build output)
- [x] Commit rules enforced: `tools/git-hooks/commit-msg` (`make hooks`),
      `tools/scripts/check_commit_msg.py`, `.github/workflows/commit-rules.yml`
- [x] GTS validation: `make gts-check` = gears-rust's `gts-validator --strict` +
      `tools/scripts/check_gts_ids.py`; `.github/workflows/gts-validation.yml`
- [x] `AGENTS.md`: gear conventions (toolkit-contract `Api` + REST projection, canonical
      errors, secure ORM, ClientHub, outbox) and crate naming (`vh-*`)
- [x] Cargo workspace (edition 2024, pinned toolchain, strict clippy, `unsafe_code = forbid`)
- [x] `Gears.toml` with `dev`, `e2e`, `demo`, `docker` environments; `apps/votehub-server` in sync
      (`make gears-sync`)
- [x] `make demo-accounts` brings up the desktop launcher: Postgres, Keycloak realm with demo
      users, OpenBao in dev mode, Mailpit, a small HTTP receiver that displays webhooks
      (`deploy/compose`; the CI `launcher` job starts it for every pull request). Since then
      it has three setups: `make demo-switch` (switch between the demo users),
      `make demo-accounts` (Keycloak) and `make prod` (Keycloak, no users)
- [x] Makefile targets and CI: `lint`, `test`, `coverage`, `web-check`, `build`, `e2e`, `all`
      (`.github/workflows/ci.yml`)
- [x] Make files as in gears-rust: driver `Makefile`, `votehub.mk`, `.gears-dna/gears.mk`
      (gears.mk 1.1.1); `make ci` = fmt, clippy, nextest, cargo-deny, dylint
      (`cargo gears lint --dylint`), manifest, gears-sync, GTS; `deny.toml`,
      `.config/nextest.toml`

**Done when** `make all` is green on a server with platform gears only, and
`make demo-accounts` serves the OpenAPI UI at `/cf/docs` and a Keycloak sign-in page.

## Phase 1 — `docs/PRD.md`

- [x] Draft: vision, personas, elections, question types, audience, voting rules,
      anonymity, results visibility, four panels, identity, licensing tiers, NFRs,
      success metrics, open questions
- [x] §0 alignment with gears-rust#6713 (demo scenario, what the issue changes)
- [x] §0.1 platform-backed requirements: live results (VH-LIVE), groups (VH-GRP),
      sign-up and sign-in (VH-AUTH), deployment shapes (VH-DEP)
- [x] Rewrite the body to match §0 (elections, RBAC roles, groups, registered voters
      only, release flow, integrations) — PRD revision 2; dropped ids listed in PRD §15
- [x] Resolve open questions — decisions D1–D9 in PRD §14
- [ ] PRD reviewed and accepted by the maintainers

## Phase 2 — `docs/DESIGN.md` and `docs/ADR/`

- [x] DESIGN draft: scenario, platform gears used, VoteHub gears, identity and RBAC,
      self-registration and social login, groups, data model, flows (cast,
      reconcile/release, recovery, webhooks, live dashboards), secret ballots, licensing,
      events with GTS topics, API, frontend, deployment, testing
- [x] ADRs 0001–0020 written (`proposed`) with an index
- [x] All GTS identifiers valid (`make gts-check` passes)
- [x] Consistency review of DESIGN and ADRs against PRD revision 2 and the gears-rust
      sources (DESIGN revision 2; notes in ADR-0004, ADR-0007, ADR-0016)
- [ ] DESIGN approved by the maintainers
- [ ] ADRs `accepted` (still `proposed`: acceptance is the maintainers' call)
- [x] Open design questions (DESIGN §17) have owners — 14 items with owner, upstream
      issue, phase needed by and status

## Phase 3 — `docs/arch/` guides

Written in phase 3 ([index](arch/README.md)); each guide states what is true in phase 0
and what changes in later phases.

| Done | Guide | Content |
|------|-------|---------|
| [x] | [`multi-tenancy.md`](arch/multi-tenancy.md) | tenant tree (root → universities → faculties), tenant types and modes, barriers, Tenant Resolver, account = top-level tenant |
| [x] | [`users-and-groups.md`](arch/users-and-groups.md) | AM users, self-registration through Onboarding, invitations, groups in Resource Group, sending elections to groups, eligibility snapshot |
| [x] | [`authentication.md`](arch/authentication.md) | Keycloak realm (verify email, forgot password, brute force, GitHub/Google brokering, theme), OIDC code + PKCE in the SPA, OIDC AuthN plugin, SecurityContext, acting in a sub-tenant |
| [x] | [`events-and-live-updates.md`](arch/events-and-live-updates.md) | VoteHub topics and event types (GTS ids, schemas, registration in Types Registry), consumer groups, browser subscriptions over SSE, coalescing, fallback relay |
| [x] | [`authorization.md`](arch/authorization.md) | RBAC built-in roles, inheritance, collection scope, PEP per endpoint, policy table, interim PDP mode |
| [x] | [`licensing.md`](arch/licensing.md) | tiers, `active_elections`, `voters_per_election`, `secret_ballots`, catalog, License/Quota Enforcement projection, plan changes |
| [x] | [`product-administration.md`](arch/product-administration.md) | root tenant, product roles, admin-resource contract, audit, what is never visible |
| [x] | [`secret-ballots.md`](arch/secret-ballots.md) | separation guarantee, flows, residual risk, tests |
| [x] | [`gears.md`](arch/gears.md) | phases 4–5 inventory: platform crates, versions, gaps (moved to [`PLATFORM-GAPS.md`](PLATFORM-GAPS.md) in phase 4); VoteHub gear contracts (filled in by phase 5) |

## Phase 4 — Platform gears (crates.io `cf-gears-*`)

"Done" means pinned in `Cargo.toml`, linked into `votehub-server`, listed in every
environment of `Gears.toml`, configured in `config/{dev,e2e,demo,docker}.yaml`, and started
by `make e2e` (which checks each gear's REST paths). End-to-end use (Keycloak sign-in,
events between VoteHub gears) is the phase named in [`gears.md`](arch/gears.md) §1.
`make demo-accounts` and `make prod` sign in with Keycloak since phase 6; `dev`, `e2e` and `demo` use static stand-ins.
Gaps are in [`PLATFORM-GAPS.md`](PLATFORM-GAPS.md).

| Done | Gear | Use | When |
|------|------|-----|------|
| [ ] | Flight Control (api-gateway, service-discovery, grpc-hub, types-registry, authn-resolver) | edge, discovery, transport, GTS, AuthN | MVP — the five gears are linked in-process; Flight Control itself is not published (PG-10) |
| [x] | OIDC AuthN plugin | Keycloak JWT validation | MVP — in use in the launcher since phase 6; `dev` and `e2e` use the static plugin (PG-12, PG-13) |
| [x] | Account Management + Keycloak IdP plugin, Tenant Resolver | tenants, users, groups | MVP — in use since phase 6; the static IdP plugin stands in for Keycloak in `dev` and `e2e` (PG-14) |
| [ ] | AuthZ Resolver + RBAC, Resource Group | roles; user groups that elections are sent to; election collections | MVP (interim PDP until RBAC ships) — Resource Group in use; RBAC not available (PG-02), so the `vh-access` gear decides |
| [x] | Event Broker | election and ballot events; live dashboard updates to browsers (SSE) | MVP — browser consumption gaps PG-07, PG-08 |
| [x] | Keycloak (container / Helm) | sign-in, email confirmation, forgot password, GitHub/Google brokering | MVP — container in the launcher since phase 0; Helm in phase 8 |
| [ ] | CredStore (OpenBao/Vault), OAGW | webhook credentials and outbound calls | MVP — CredStore linked with the static plugin (Vault plugin unpublished, PG-09); OAGW pinned, not linked (PG-01, [#25](https://github.com/constructorfabric/gears-demo-votehub/issues/25)) |
| [x] | License Resolver / Enforcement, Quota Resolver / Enforcement | tiers | MVP — License Enforcement is the License Resolver backend (PG-19) |
| [x] | Cluster (+ standalone plugin) | required by Event Broker and OAGW on a database; leader election, failover in Kubernetes | linked in phase 4 (standalone); failover in phase 8 (PG-21) |
| [x] | ToolKit: `toolkit`, `toolkit_contract`, `toolkit_transport_grpc`, `toolkit_security`, `toolkit_db`, `toolkit_gts`, `toolkit_odata`, `toolkit_canonical_errors`, `toolkit_trace_context` | gear framework | MVP — pinned; used from phase 5 |

- [x] Pin versions in `Cargo.toml` and `Gears.toml`; `cargo gears manifest validate`
      accepts all three environments (29 entries each). `cargo gears ls gears` lists only
      cargo-gears' own catalog, which lacks most 1.0 gears (PG-27)
- [x] Record the list and any gaps in [`docs/arch/gears.md`](arch/gears.md) §1
- [x] Write every gap with an ID, severity, component and upstream issue:
      [`docs/PLATFORM-GAPS.md`](PLATFORM-GAPS.md) (PG-01 to PG-28, and what phase 6 found)
- [x] Re-validate the gaps; file the ones without an issue as sub-issues of
      constructorfabric/gears-rust#6713 (#6876–#6887, constructorfabric/cargo-gears#132)
      and post the summary there
- [ ] Review the gaps with the gears-rust maintainers

## Phase 5 — VoteHub gear contracts

| Done | Gear | Crates | Contract highlights |
|------|------|--------|---------------------|
| [x] | Election Manager | `vh-elections`, `-sdk` | CRUD, schedule/open/close/release, eligibility snapshot, `get_for_voting`, `is_in_snapshot` |
| [x] | Ballot Box | `vh-ballot-box`, `-sdk` | `cast`, `my_participations`, `counts`, `sealed_ballots` (Results Engine only) |
| [x] | Results Engine | `vh-results`, `-sdk` | turnout, results, reconciliation status, dashboards, exports |
| [x] | Notification Manager | `vh-notifications`, `-sdk` | webhooks CRUD/test, deliveries, messages |
| [x] | Voting methods | `vh-methods-sdk`, `vh-method-single`, `vh-method-multiple`, `vh-method-rating` | `VotingMethodV1` and the plugin type schema in the SDK; GTS registration |
| [x] | Onboarding | `vh-onboarding`, `-sdk` | public sign-up (email + password, social completion), `SelfSignupIdpV1` for Keycloak; the SDK was added so the contract follows the gear conventions |
| [x] | Licensing | `vh-licensing`, `-sdk` | catalog, license, plan change |
| [x] | Product Admin | `vh-product-admin`, `-sdk` | admin-resource registry; `AdminResourcesV1` in the SDK, implemented by every gear |

Per gear: toolkit-contract `Api` + REST projection (stubs answering `501` are enough to
generate OpenAPI for the mock), GTS types, PEP calls listed, migrations planned.

- [x] Topic and event-type schema files (DESIGN §11.1) registered in Types Registry
- [x] Election-collection Resource Group type registered in Types Registry
      (`gts.cf.core.rg.group.v1~vh.votehub.elections.collection.v1~`)
- [x] Merged OpenAPI generated, so the mock's fake live stream and MSW handlers use the
      real shapes: [`docs/api/openapi.json`](api/openapi.json), `make openapi`,
      `make openapi-check`

## Phase 6 — Clickable mock UI with real sign-in, tenants, users and groups

### 6.1 Frontend foundation (`apps/web`, until phase 9 `apps/web-mock`)

- [x] App scaffold: React 19, Vite, TypeScript strict, Tailwind CSS, shadcn/ui, React
      Router, TanStack Query, React Hook Form + Zod, Recharts, `oidc-client-ts`
- [x] Typed client from OpenAPI; per-gear `mock|live` switch; `MOCK` badge
- [x] Mocks of the VoteHub gears not yet built: in-memory functions
      (`apps/web/src/mocks`). MSW request handlers were planned and dropped: the
      gears replace the mocks one by one in phase 7
- [x] Skins: seven looks of the web UI, chosen by the user
- [x] App shell: organization switcher, panel switcher by role, user menu

### 6.2 Real platform wiring

- [x] Keycloak sign-in (OIDC + PKCE) end to end through the gateway's OIDC AuthN plugin;
      realm with verify email, forgot password, brute force, VoteHub theme
- [x] `vh-onboarding`: self-registration → confirmation email in Mailpit → first sign-in
      as tenant admin of a new organization
- [x] Social login with GitHub/Google (mock OIDC provider in CI); tested with the mock
      provider and a stand-in for GitHub only, the real ones need client ids
- [x] Sign-in with GitHub can be switched on in a deployment that already runs:
      `deploy/compose/social-sign-in.sh` hands the settings to Keycloak after each start of
      `make prod`, `make demo-accounts` and the DigitalOcean deployment. The sign-in buttons
      stay when self-registration is off
- [x] Import from GitHub (VH-AUTH-010): members of an organization or a team, who of them is
      not in VoteHub yet, and invitations for the chosen ones, who can
      then sign in with GitHub. Checked with a real Keycloak and a stand-in for GitHub
  - [ ] Try it with a real GitHub organization and OAuth app
- [x] Account Management: root tenant, universities, faculties; users invited by tenant
      admins (Keycloak set-password email in Mailpit)
- [x] User groups in Resource Group (create, nest, members)
- [x] Roles via RBAC, including roles assigned to groups (or the interim PDP, ADR-0004):
      interim PDP, the `vh-access` gear
- [x] Product admin bootstrap: the pre-provisioned Platform Administrator signs in to
      `/product`
- [x] `vh-licensing` with the three tiers and the License page

### 6.3 Panels

| Done | Panel | Real in phase 6 | Mock in phase 6 |
|------|-------|-----------------|-----------------|
| [x] | Sign-in / sign-up | Keycloak sign-in, confirmation, reset, social; VoteHub sign-up pages | — |
| [x] | User panel | profile, my tenant and roles | eligible elections, my participations, released results |
| [x] | Voting panel | — | full flow incl. "already voted", "not eligible", "closed" |
| [x] | Vote Admin | users, groups (Resource Group), sub-tenants, role assignments (if RBAC available), license | elections, builder with *Send to groups*, live dashboard (fake stream), close/reconcile/release, webhooks, audit |
| [x] | Product Admin | tenants and users (platform APIs), read-only | VoteHub resources, charts, audit |

- [x] The demo scenario can be clicked through end to end (real sign-in and tenancy,
      mocked voting)
- [x] Playwright covers the real parts, against its own server and against the launcher
- [x] Code review of the phase: failed social sign-ups free the user, their founders are
      listed among the users, interrupted sign-ups are undone, a session survives a
      sleeping computer, a faculty's form knows the university's plan and never makes a
      secret election open

## Phase 7 — Business gears

- [x] **Voting methods** (single, multiple, rating) with schemas
- [x] **Election Manager** — lifecycle, scheduler, sending to Resource Group groups,
      eligibility snapshot, per-voter `invited` events, licence checks; its screens in
      Vote Admin and the user panel are live
  - [x] release after reconciliation: refused until the Results Engine reports that the
        totals match
  - [x] a longer text for each question, in Markdown (VH-QST-015), with a preview in the
        builder; no raw HTML and no remote images on a ballot
  - [x] election collections and managers scoped to them
        ([authorization.md](arch/authorization.md#6-interim-state-vs-target))
  - [x] demo elections in `config/demo-data.json`
  - [x] kinds: election, poll and survey (VH-ELE-010, VH-ELE-011, ADR-0019), from the
        builder to the ballot, Product Admin, webhooks and the demo data. On screen the three
        share the *Voting* menu, with an entry and columns for each kind
- [x] **Ballot Box** — acceptance, uniqueness, the plan's voter limit, open and sealed
      ballots, outbox; the voting panel and *My votes* are live
  - [x] optional questions (VH-QST-010): voters may skip them, and tallies expect fewer
        answers
  - [x] reading stored ballots, for the Results Engine's identity only
- [x] Code review of the two gears: every member of a large group is invited, the voter
      list has its own permission, the licence count survives concurrent changes, an
      election extended at the last moment stays open, 1,000 options at most so that every
      ballot's event fits into Event Broker
- [x] **Results Engine** — turnout and tallies counted once per event, reconciliation with
      Ballot Box, quorum, release gate, results hidden for fewer than 3 secret ballots; its
      figures in Vote Admin and the results in the user panel are live
  - [x] ballots per day on the overview, limited to a manager's collections
  - [x] export of released results as a CSV file with sums only (VH-RES-016), from *Close &
        release*; what is held back on screen is held back in the file
- [x] **Live updates** in the browser through Event Broker SSE
  - [x] `results.live` published, at most four updates per second and election;
        `live-state` API
  - [x] SPA subscribes: one subscription per tab; it asks `live-state` every five seconds
        only while the stream is down, and voters follow elections with live results
- [x] **Notification Manager** — signed webhooks with their secrets in CredStore, delivery
      history, repeated attempts and a limit per organization; mails about invitations,
      reminders and releases. Deliveries go out directly until OAGW can be linked
      ([PG-01](PLATFORM-GAPS.md#pg-01))
- [x] **Product Admin** — registry, search and audited edits over the admin contracts of
      every gear, platform overview, `/product` screens

Not in the web UI yet: the tenant's *Audit* page and *Recent activity* in Vote Admin. They
wait for the platform's audit gear; only the mock mode (`npm run dev:mock`) shows them, with
sample data.

Each: contract → implementation → migrations → unit and DB tests → e2e → remove the
mock (`apps/web/src/mocks`) and `MOCK` badges for that gear. The gears are built in the
order above and their screens connected one by one.

## Phase 8 — Integration, demo and hardening

- [x] Scenario e2e (DESIGN §1 steps 1–9) on the desktop launcher in every PR:
      `testing/e2e/scenario.py`, in `make e2e` and, with both kinds of sign-in, in the CI
      `launcher` job.
- [x] Recovery demo scripted (stop/restart Results Engine) and tested:
      `make demo-switch-engine-stop` / `-start`, step 7 of the scenario e2e.
- [x] Live-update e2e: a vote reaches the manager's chart within 2 s with no polling;
      audience rules per event type; secret elections stream turnout only
      (`testing/e2e/live.py`, `apps/web/e2e/local/live.spec.ts`).
- [x] Sign-up e2e: self-registration, confirmation, reset, social (mock provider):
      `apps/web/e2e/launcher`, run by the CI `launcher` job.
- [x] Helm chart with the server as one pod ([`deploy/helm/votehub`](../deploy/helm/votehub/README.md)),
      and the scenario e2e on it, on kind, every night (`make kind-up kind-scenario`).
- [ ] Gears out of process, with one chart per VoteHub gear; the nightly run on that shape.
      Blocked by [PG-11](PLATFORM-GAPS.md#pg-11): the platform gears VoteHub calls have no
      remote client. Tracked in [#26](https://github.com/constructorfabric/gears-demo-votehub/issues/26).
- [ ] Event Broker and Flight Control replica failover. Needs the item above: both run
      inside the server's process until then.
- [x] 10,000-voter load test (`make load`, nightly); secret-ballot leak tests (API and
      admin: `testing/e2e/leaks.py`; events and logs: `testing/e2e/events.py`).
- [x] Presenter guide: [`docs/DEMO.md`](DEMO.md) with the script and role logins.

## Phase 9 — Production frontend

- [ ] ADR for the production frontend:
      [ADR-0020](ADR/0020-production-frontend-from-the-mock-ui.md) is written (`proposed`);
      the maintainers decide
- [x] Production builds without mocks: screens take their types and lookups from `src/api`,
      the mocks load only in mock mode, and the build fails when it contains demo data
- [x] `apps/web-mock` renamed to `apps/web`, with the paths in Docker, Make, CI and the docs
- [ ] The tenant's *Audit* page and *Recent activity* on real data; they wait for the
      platform's audit gear. Tracked in [#27](https://github.com/constructorfabric/gears-demo-votehub/issues/27)

---

## Open questions

Product questions are decided in [PRD §14](PRD.md#14-decisions-on-former-open-questions);
design questions, with owners, are tracked in
[DESIGN §17](DESIGN.md#17-open-design-questions). The ones that gate phases:

| # | Question | Where | Status |
|---|----------|-------|--------|
| 1 | RBAC timing and the interim PDP (today's authz plugins have no role matrix) | DESIGN §17 (1), ADR-0004 | open; tracked in [#18](https://github.com/constructorfabric/gears-demo-votehub/issues/18) |
| 2 | License / Quota Enforcement fit, including cap reductions below usage | DESIGN §17 (2), (9), ADR-0007 | open; tracked in [#19](https://github.com/constructorfabric/gears-demo-votehub/issues/19) |
| 3 | Keycloak layout | DESIGN §17 (3) | decided for the demo: one realm |
| 4 | Vote changes before close | PRD D4 | decided: no |
| 5 | Prices of Town Hall and Referendum | PRD D1 | decided: illustrative $49 / $299, no payment |
| 6 | Voter limit fixed at scheduling, raised on upgrade | PRD D2 | decided: yes |
| 7 | AM self-service onboarding and invitation emails | DESIGN §17 (5), ADR-0018 | open; tracked in [#20](https://github.com/constructorfabric/gears-demo-votehub/issues/20) |
| 8 | Event Broker consumers: JOIN filters, named groups, personal events in sub-tenants | DESIGN §17 (6), (12), ADR-0016 | open; tracked in [#21](https://github.com/constructorfabric/gears-demo-votehub/issues/21) |
| 9 | Context tenant wire format; barrier crossing for product roles | DESIGN §17 (10), (11) | open; tracked in [#18](https://github.com/constructorfabric/gears-demo-votehub/issues/18) |
| 10 | One name on screen for elections, polls and surveys together | ADR-0019 | decided: *Voting* for the area, *activities* where they are counted together; code, API and GTS ids keep *election* |
| 11 | A fourth kind for committee decisions (approve, reject or abstain on a proposal, with a pass threshold) | ADR-0019 | proposed; needs a new rule, the pass threshold; tracked in [#24](https://github.com/constructorfabric/gears-demo-votehub/issues/24) |
