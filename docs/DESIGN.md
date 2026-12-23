# VoteHub — Technical Design

| | |
|---|---|
| Status | Revision 2: aligned with PRD revision 2 (consistency review done); awaiting maintainer review |
| Built for | [gears-rust#6713 — Demo application for Platform v1.0](https://github.com/constructorfabric/gears-rust/issues/6713), targeting [gears-rust#5448 — Platform 1.0 scope](https://github.com/constructorfabric/gears-rust/issues/5448) |
| Requirements | [PRD.md](PRD.md) revision 2 (its §14 records the product decisions this design follows) |
| Decisions | [ADR/](ADR/README.md) |
| Plan | [PLAN.md](PLAN.md) — phase 2 |

VoteHub is the **reference demo application for Gears Platform 1.0**: a browser-based
service for running elections and polls across independent organizations. It exists to
show an adopting team how a real product is built *on* the platform — identity, tenants,
access, events, types, outbound calls, credentials and distributed deployment all come
from platform gears — and to exercise those gears end to end.

Requirement ids (`VH-…`) refer to the PRD. Decisions with real alternatives are recorded
as ADRs and only summarized here.

<!-- toc -->

- [1. Demo scenario](#1-demo-scenario)
- [2. Architecture overview](#2-architecture-overview)
- [3. Principles and constraints](#3-principles-and-constraints)
- [4. Platform gears used](#4-platform-gears-used)
- [5. VoteHub gears](#5-votehub-gears)
- [6. Identity, tenancy and access](#6-identity-tenancy-and-access)
- [7. Domain model and storage](#7-domain-model-and-storage)
- [8. Key flows](#8-key-flows)
- [9. Secret ballots](#9-secret-ballots)
- [10. Licensing](#10-licensing)
- [11. Events](#11-events)
- [12. API surface](#12-api-surface)
- [13. Frontend](#13-frontend)
- [14. Deployment](#14-deployment)
- [15. Testing and Platform 1.0 criteria](#15-testing-and-platform-10-criteria)
- [16. Traceability](#16-traceability)
- [17. Open design questions](#17-open-design-questions)

<!-- /toc -->

---

## 1. Demo scenario

From the issue, the scripted walkthrough the design must support:

1. A **university election manager** (Northbridge University) opens a *Faculty council
   election* for the **Engineering students** group.
2. A **registered student** in that group signs in and votes once.
3. A **second submission is rejected** (one accepted ballot per voter).
4. A **staff member outside the group** cannot vote (not eligible).
5. A **user from another university** (Southgate University) cannot even see the
   election (tenant isolation).
6. The manager watches **turnout rise** live, **closes voting**, sees that the
   **quorum** was reached and the totals **reconcile**, and **releases the tally**.
7. Resilience: the presenter **stops the Results Engine**, students keep voting, the
   engine **restarts and catches up without double counting**.
8. Integration: released results are **sent to a webhook** on the bundled receiver,
   using tenant-specific credentials from CredStore through OAGW.
9. A **product administrator** in the root tenant finds both universities, their users,
   elections and plan usage in the product admin panel.

Seed data: two universities (top-level tenants) with faculties as sub-tenants, users
in each role, groups (Engineering students, Staff, …), a few elections in every state.
Each role signs in from a separate browser session or profile.

The four panels of the PRD map onto the issue's three interfaces:

| PRD panel | Issue interface | Main users |
|-----------|-----------------|------------|
| Voting panel (`/vote/:id`) | User interface | voters |
| User panel (`/me`) | User interface | everyone signed in |
| Vote Admin panel (`/admin`) | Vote Admin interface | tenant admins, election managers, observers, auditors |
| Product Admin panel (`/product`) | Product admin interface | product administrators (root tenant) |

---

## 2. Architecture overview

### 2.1 System context

```mermaid
flowchart LR
    user([Voter / manager / admin]) --> web["VoteHub web app<br/>(SPA, 4 panels)"]
    web -->|OIDC code + PKCE| kc[Keycloak<br/>local IdP]
    web -->|HTTPS /cf/* + Bearer JWT| fc
    subgraph platform[Gears Platform 1.0]
      fc["Flight Control<br/>api-gateway · service-discovery · grpc-hub ·<br/>types-registry · authn-resolver (OIDC)"]
      iam["IAM: account-management · tenant-resolver ·<br/>authz-resolver + RBAC · resource-group"]
      eb[event-broker]
      cs[credstore]
      oagw[OAGW]
    end
    fc --- iam
    vh["VoteHub gears<br/>elections · ballot-box · results-engine ·<br/>notification-manager · onboarding · licensing · product-admin"] --- fc
    web -.->|live updates: Event Broker SSE| eb
    vh --> eb & cs & oagw
    oagw --> rcv[Bundled HTTP receiver<br/>webhooks / test notifications]
    iam --> kc
    platform & vh --> pg[(PostgreSQL)]
```

### 2.2 Two deployment shapes, one codebase

| Shape | Who | How |
|-------|-----|-----|
| **Desktop (embedded)** | presenters, developers | one `votehub-server` process links every platform and VoteHub gear in-process; a launcher starts PostgreSQL, Keycloak, OpenBao (CredStore backend) and the HTTP receiver; no internet after setup |
| **Cloud (distributed)** | Kubernetes | Flight Control as the platform pod; IAM, Event Broker, CredStore, OAGW and each VoteHub gear as their own pods discovered through Flight Control's directory; Helm charts |

The choice is configuration only: every VoteHub gear exposes toolkit-contract `Api`
contracts with a REST projection, so callers use the same SDK trait in-process or over
gRPC ([ADR-0015](ADR/0015-deployment-profiles.md)).

---

## 3. Principles and constraints

1. **Platform first.** If a Platform 1.0 gear provides a capability, VoteHub uses it,
   even where a smaller custom solution would do. Gaps found are reported upstream, not
   papered over. ([ADR-0001](ADR/0001-platform-1-0-reference-demo.md))
2. **Meet the 1.0 gear criteria** (#5448) for VoteHub's own gears: C2 (SecurityContext,
   PEP through authz-resolver, identity/tenants only through resolvers), C3
   (toolkit-contract `Api`, REST projection, in-process and OoP), C4 (image + Helm chart),
   C7 (coverage gate), C8a (Postgres).
3. **Tenant = organization.** Universities are top-level tenants; faculties and
   departments are sub-tenants. Every business row carries `owner_tenant_id` and is read
   through the secure ORM with a scope from the PDP.
4. **An administrative role alone grants no vote.** Voting requires the `voter`
   permission *and* membership in the election's frozen eligibility snapshot.
5. **No ballot choices in notifications, logs, traces or audit views.** For secret
   ballots, participation and choices are stored apart and never joined. The demo makes
   **no claim of cryptographic anonymity**. ([ADR-0006](ADR/0006-secret-ballots.md))
6. **Exactly-once effects** on top of at-least-once delivery: transactional outbox on the
   producer side, idempotent consumers keyed by event id.
7. Gears conventions: DDD-light layout, canonical errors (RFC 9457), OData lists,
   `unwrap`/`expect` denied, `unsafe` forbidden.

---

## 4. Platform gears used

| Layer | Gear / library | VoteHub use |
|-------|----------------|-------------|
| Platform | **Flight Control** (`cf-gears-flight-control`) | hosts api-gateway, service-discovery, grpc-hub, types-registry and authn-resolver in the distributed shape |
| Platform | **API Gateway** | one entry point for the user, vote-admin and product-admin APIs; OpenAPI at `/cf/docs` |
| Platform | **Service Discovery** | locate VoteHub services as instances start and restart |
| Platform | **gRPC Hub** | calls between separately deployed gears |
| Platform | **Types Registry** | GTS schemas for voting methods, ballots, results, admin resources, **Event Broker topics and event types** (§11), Resource Group types (§6.6) |
| Platform | **AuthN Resolver** + **OIDC AuthN plugin** | validate Keycloak-issued JWTs; reject unauthenticated voting requests |
| IdP | **Keycloak** (via AM's Keycloak IdP plugin) | sign-in, self-registration pages, email confirmation, forgot password, GitHub/Google brokering, brute-force protection (§6.5) |
| Platform | **Account Management** + **Keycloak IdP plugin** | tenants (universities, faculties), users, tenant types, managed / self-managed modes, user groups (through Resource Group) |
| Platform | **Tenant Resolver** (AM-backed) | active organization and its department hierarchy |
| Platform | **AuthZ Resolver** + **RBAC** | roles assigned to users and groups at tenant scope, inherited by sub-tenants; PDP for every VoteHub PEP |
| Platform | **Resource Group** | **user groups** (AM user-group type) that elections are sent to and roles are assigned to; **election collections** (VoteHub group type) for manager scope (§6.6) |
| Platform | **Event Broker** | tenant-scoped election and ballot events between gears; **live dashboard updates to browsers over SSE**; consumers resume after restart (§8.5, §11) |
| Platform | **Cluster** | needed with its standalone plugin (Event Broker and OAGW on a database require it); replica coordination and failover in the distributed shape (leader election for schedulers) |
| Platform | **CredStore** (OpenBao / Vault backend) | per-tenant webhook credentials, rotated without config changes |
| Platform | **OAGW** (outbound API gateway) | authenticated calls to webhook receivers, per-tenant outbound limits |
| Platform | **License Resolver / License Enforcement**, **Quota Resolver / Quota Enforcement** | plan features (secret ballots) and limits (active elections) — see §10 |
| ToolKit | `toolkit`, `toolkit_contract`, `toolkit_transport_grpc`, `toolkit_security`, `toolkit_db`, `toolkit_gts`, `toolkit_odata`, `toolkit_canonical_errors`, `toolkit_trace_context` | gear lifecycle and ClientHub; typed contracts and gRPC transport; SecurityContext; secure ORM + outbox; GTS ids; lists; errors; tracing without ballot choices |

Availability: RBAC (gears-rust#4320, #6334) and AM-owned groups (#6331) are in flight
for 1.0. Until they land, VoteHub runs with an interim PDP configuration — see
[ADR-0004](ADR/0004-authorization-rbac-and-resource-groups.md). VoteHub tracks each
dependency's version in `Gears.toml`.

---

## 5. VoteHub gears

Crate prefix `vh-`; each gear has `<name>-sdk` (contracts, models, remote client) and
`<name>` (implementation), as the 1.0 criteria require. Decomposition rationale:
[ADR-0005](ADR/0005-gear-decomposition.md).

| Gear | Responsibility | Depends on |
|------|----------------|------------|
| **Election Manager** (`vh-elections`) | election definitions (questions, options, method per question), voting window, eligible groups, **eligibility snapshot frozen at opening**, quorum rule, lifecycle and scheduler, results visibility and **tally release**, election collections | AM, Resource Group, AuthZ, Types Registry (methods), licensing, Event Broker |
| **Ballot Box** (`vh-ballot-box`) | eligibility check against the snapshot, voting window, ballot validation by the method plugin, **one accepted ballot per voter** (DB-enforced), participation vs. sealed choices for secret ballots, acceptance events through the outbox | Election Manager SDK, AuthZ, voting-method plugins, Event Broker |
| **Results Engine** (`vh-results`) | consume acceptances **exactly once**, live turnout, tallies (open ballots live, secret ballots at close), **reconciliation** against Ballot Box, quorum evaluation, result snapshots, dashboards, exports | Event Broker, Ballot Box SDK, Election Manager SDK, method plugins |
| **Notification Manager** (`vh-notifications`) | consume lifecycle events; invitations, reminders, "results released" messages and **webhooks** to tenant endpoints through OAGW with credentials from CredStore; delivery history | Event Broker, OAGW, CredStore, AM |
| **Voting methods** (`vh-method-single`, `vh-method-multiple`, `vh-method-rating`) | in-process plugins: ballot validation, counting rules, JSON schemas for the voting form and results; registered in Types Registry | Types Registry |
| **Onboarding** (`vh-onboarding`) | self-service sign-up: creates the organization (AM tenant) and provisions the user through AM, then hands email confirmation to Keycloak; completes first social sign-ins (§6.5) | AM, Keycloak (through AM's IdP plugin), licensing, CredStore (service-account secret) |
| **Licensing** (`vh-licensing`) | plan catalog (three tiers), plan per account, License API; projects plans onto platform License Enforcement grants and Quota Enforcement caps | License / Quota resolvers, AM |
| **Access** (`vh-access`) | interim role store and policy decision point until platform RBAC ships ([ADR-0004](ADR/0004-authorization-rbac-and-resource-groups.md)): role matrix, assignments to users and groups, the caller's own access | AM, Resource Group, AuthZ Resolver |
| **Product Admin** (`vh-product-admin`) | the Django-admin-like backend: registry of admin resources contributed by every gear, cross-tenant search, metadata view/edit (never secrets, never ballot choices), audit | every VoteHub SDK, AM, RBAC |

Layout of each implementation crate:

```
src/api/rest/      REST projection of the contract (OperationBuilder), DTOs
src/contract/      toolkit-contract Api implementation (in-process + gRPC server)
src/domain/        services, state machines, policies (no I/O types)
src/infra/storage/ sea-orm entities (Scopable), repositories, migrations
src/infra/events/  outbox producers, event-broker consumers
src/config.rs, src/gear.rs
```

---

## 6. Identity, tenancy and access

Details go to `docs/arch/` in phase 3; this section fixes the model.
([ADR-0002](ADR/0002-identity-and-tenancy-on-account-management.md),
[ADR-0003](ADR/0003-product-administration-from-root-tenant.md),
[ADR-0004](ADR/0004-authorization-rbac-and-resource-groups.md))

### 6.1 Tenant tree

```mermaid
flowchart TD
    root["VoteHub Platform (root tenant)<br/>product administrators"]
    nb["Northbridge University<br/>top-level · account"]
    nbe["Faculty of Engineering<br/>sub-tenant · managed"]
    nbs["Faculty of Sciences<br/>sub-tenant · managed"]
    sg["Southgate University<br/>top-level · account"]
    sgl["School of Law<br/>sub-tenant · managed"]
    root --> nb & sg
    nb --> nbe & nbs
    sg --> sgl
```

* **Account Management** owns the tree, tenant types (`root`, `organization`,
  `department`) and modes. Universities are top-level tenants; their faculties are
  managed sub-tenants, so university admins administer them by inheritance.
* A **top-level tenant is the account**: it holds the licence plan; sub-tenants share it.
* **Users** are provisioned by AM through the Keycloak IdP plugin and belong to one
  tenant (AM's model). Membership of other units is expressed through **groups** and
  **role assignments at a sub-tenant**, not by moving users.
* The root tenant id is toolkit-security's default tenant id
  (`00000000-df51-5b42-9538-d2b56b7ee953`); AM's `bootstrap.root_id` and the Keycloak IdP
  plugin's platform tenant id are set to the same value.
* Universities are **self-managed** (isolation barriers); faculties are managed.
* Two ways in, both provisioned **through AM** (§6.5): **self-registration** (a new user
  creates a new organization) and **invitation** (a tenant admin adds a user to theirs).
  Keycloak sends the confirmation, set-password and reset emails (captured by the
  bundled mail receiver on the desktop).

### 6.2 Authentication

* The SPA signs in with **OIDC authorization code + PKCE** against Keycloak (one realm
  per deployment in the demo; AM's Keycloak IdP plugin keeps each tenant as a group under
  `/tenants` and binds every user to their tenant with an immutable `tenant_id`
  attribute — see [arch/authentication.md](arch/authentication.md)).
* Every API call carries `Authorization: Bearer <JWT>`; the api-gateway asks the AuthN
  Resolver, which uses the **OIDC AuthN plugin** to validate the token and build the
  `SecurityContext` (`subject_id` = user, `subject_tenant_id` = user's tenant).
* Acting in a sub-tenant (a faculty) uses the platform's tenant context selection
  (request names the context tenant; the PDP checks the caller's inherited role). The UI
  exposes it as the organization switcher.
* Keycloak realm settings (imported by the launcher / Helm): *Verify email* on, *Forgot
  password* on, *Login with email* on, brute-force detection on, GitHub and Google
  identity providers (enabled when client ids are configured), VoteHub login theme. The
  Keycloak *registration* form itself stays **off**: sign-up goes through VoteHub so that
  every user is created through AM with a tenant (§6.5).

### 6.3 Roles (RBAC)

Built-in roles, defined in configuration, assigned to users or groups at a tenant and
inherited by its sub-tenants:

| Role | Can |
|------|-----|
| `tenant_admin` | manage sub-tenants, users, groups, role assignments, webhook settings, licence plan (owners of the account) |
| `election_manager` | create, edit, open, close elections and release tallies — **only in the election collections** (Resource Group) they are assigned to |
| `voter` | see and vote in elections whose eligibility snapshot contains them |
| `observer` | read elections, live turnout and released results; no changes |
| `auditor` | read audit records, event history and webhook delivery history; no ballot choices |
| `product_admin` (root tenant only) | product admin panel: all tenants' metadata, plans, usage; edit metadata except secrets |
| `product_support` (root tenant only) | product admin panel, read-only |

Permission = (resource type, action) checked by each gear's PEP. Example policy rows:

| Resource type (GTS) | Action | Roles |
|---------------------|--------|-------|
| `gts.vh.votehub.elections.election.v1~` | `list`, `get` | observer, auditor, election_manager, tenant_admin |
| `gts.vh.votehub.elections.election.v1~` | `list_eligible`, `get_eligible` (adds the snapshot join; the PDP cannot see snapshots) | voter |
| `gts.vh.votehub.elections.election.v1~` | `create`, `update`, `open`, `close`, `release` | election_manager (collection-scoped), tenant_admin |
| `gts.vh.votehub.ballot_box.ballot.v1~` | `cast` | voter **and** in snapshot (checked by Ballot Box) |
| `gts.vh.votehub.results.turnout.v1~` | `get` | election_manager, observer, tenant_admin |
| `gts.vh.votehub.results.result.v1~` | `get` (released) | everyone allowed to see the election |
| `gts.vh.votehub.results.result.v1~` | `get_unreleased` | election_manager, observer, tenant_admin |
| `gts.vh.votehub.audit.record.v1~` | `list` | auditor, tenant_admin |
| `gts.vh.votehub.notifications.webhook.v1~` | `configure` | tenant_admin |
| `gts.vh.votehub.admin.*` | per action | product_admin, product_support (read) |

The PDP returns row constraints (`owner_tenant_id IN …`, `in_tenant_subtree`, and
`group_ids` for collection scope) that the secure ORM applies.

### 6.4 Product administration

The root tenant is a real tenant whose users hold `product_admin` / `product_support`.
Product Admin reads and edits other gears' metadata only through **admin contracts**
each gear implements (`AdminResourcesV1`: describe, list, get, update with validation),
using dedicated `gts.vh.votehub.admin.*` resource types that the PDP grants only at the root
tenant across barriers. Ballot choices and secrets have no admin resource at all. Every
admin write is audited with a reason.

### 6.5 Self-registration, email confirmation, forgot password, social login

([ADR-0018](ADR/0018-self-service-sign-up-on-keycloak-and-am.md).) Account Management
provisions users only through its API (invite model), and a user must be bound to a
tenant. VoteHub keeps that rule and adds a small public **Onboarding** gear that calls AM
with a service account, so self-registration still produces an AM tenant and an AM user.

**Email + password sign-up**

```mermaid
sequenceDiagram
    participant U as New user (SPA /sign-up)
    participant O as vh-onboarding (public route)
    participant AM as Account Management
    participant KC as Keycloak (via AM IdP plugin)
    participant L as vh-licensing
    U->>O: POST /cf/onboarding/v1/signups {email, name, organization, password}
    O->>O: rate limit per IP/email; email not yet registered
    O->>AM: create tenant {type: organization, name} (service account)
    O->>AM: provision user in tenant {email, name, password} (VERIFY_EMAIL from the plugin's default required actions)
    AM->>KC: create user, bind to tenant
    O->>AM: assign roles tenant_admin, election_manager, voter (RBAC)
    O->>L: provision account on show_of_hands
    O-->>U: 202 "check your email"
    O->>KC: send the verification email
    KC-->>U: verification email (Mailpit on desktop)
    U->>KC: click link → email verified → sign in (OIDC)
```

* Keycloak refuses to issue tokens until the email is verified (*Verify Email* required
  action), so an unconfirmed account cannot use the API. *Resend* is on the Keycloak page.
* If any step fails after the tenant is created, Onboarding deletes the tenant
  (compensation) and answers 5xx; the user simply signs up again.
* `allow_self_registration: false` hides the sign-up page and disables the route.

**Forgot password**: Keycloak's own flow on the sign-in page (email with a reset link,
token lifetime from the realm). No VoteHub code.

**Invitation**: a tenant admin invites a user through Onboarding
(`POST /cf/onboarding/v1/invitations`), which provisions the user through AM, assigns the
roles and asks Keycloak to email a link for *Verify email* + *Update password*. That mail is
the only one: a second welcome message would say nothing new.

**Import from GitHub** (VH-AUTH-010): a tenant admin invites members of a GitHub
organization or team, in two calls.

1. `POST /cf/onboarding/v1/github-imports` takes the organization, an optional team and the
   admin's GitHub token. Onboarding reads up to 1,000 members from GitHub's GraphQL API,
   drops the token, and answers with each member's name, email (when GitHub shows one) and
   whether they are a user already. A wrong token is `400`, never `401`: the VoteHub session
   is fine.
2. `POST /cf/onboarding/v1/github-imports/{id}/invitations` invites up to 50 of them, each as
   the invitation above. The outcome is reported per person.

The list stays in memory for 30 minutes and belongs to the admin who loaded it. The server
takes GitHub account numbers from this list only, never from the browser. It connects the
GitHub account to the new user when the invitation goes to the email GitHub shows for that
person; for any other email an admin could open an account in somebody else's name. The
email counts as confirmed only if it is of a domain the GitHub organization has verified;
otherwise Keycloak asks the person to confirm it at the first sign-in.
A member who is a user of an organization the admin does not administer is not named as one.

**Social login (GitHub, Google)** through Keycloak identity brokering:

1. *Existing user*: Keycloak's first-broker-login flow links the provider identity to the
   user with the same **verified** email (Keycloak *Automatically link existing first
   login user* only on verified emails), then signs in.
2. *New user*: Keycloak creates the user from the provider's verified email, without a
   tenant. The API refuses such a token, so the SPA asks for an organization name
   (`/sign-up/organization`) and calls `POST /cf/onboarding/v1/signups/social`. Onboarding
   creates the tenant through AM and binds the user to it; the SPA renews its token and the
   user is in.

Binding an existing Keycloak user to a tenant goes beyond AM's IdP contract. VoteHub keeps
it behind a `SelfSignupIdpV1` trait implemented for Keycloak and has filed the gap upstream
(PG-03), so the logic can move into AM's Keycloak plugin later.

### 6.6 Groups and sending elections to groups

([ADR-0017](ADR/0017-groups-on-resource-group.md).)

| Group kind | Resource Group type (registered in Types Registry) | Members | Used for |
|------------|----------------------------------------------------|---------|----------|
| User group | `gts.cf.core.rg.group.v1~cf.core.am.user_group.v1~` (AM's) | users (`gts.cf.core.am.user.v1~`) | election audiences, role assignment to groups |
| Election collection | `gts.cf.core.rg.group.v1~vh.votehub.elections.collection.v1~` (VoteHub's) | elections (`gts.vh.votehub.elections.election.v1~`) | election manager scope |

* The Vote Admin panel manages user groups through the Resource Group API directly
  (create, nest, add/remove members); VoteHub stores no group data.
* An election is **sent to groups**: `eligible_groups(election_id, group_id,
  include_subgroups)`. At opening, Election Manager resolves members through Resource
  Group (transitively if requested), filters to users with the `voter` permission in the
  election's tenant, and writes the frozen `eligibility_snapshot`.
* Opening emits `gts.cf.core.events.event.v1~vh.votehub.elections.invited.v1~` **per
  eligible user** with `subject_owner` = the user; Notification Manager emails them and
  the user's SPA, subscribed with `ownership_filter: only_mine`, shows the new election
  live (PRD VH-LIVE-005, VH-GRP-003).
* Group changes after opening do not change the snapshot (stable turnout denominator).

---

## 7. Domain model and storage

One PostgreSQL instance; each gear owns its schema and migrations; cross-gear references
are UUIDs without foreign keys. Platform gears keep their own storage (AM, RBAC, Resource
Group, Event Broker, CredStore, …).

### 7.1 Election Manager (`vh_elections`)

| Table | Key columns |
|-------|-------------|
| `elections` | id, owner_tenant_id, collection_group_id, title, description, kind (`election` / `poll` / `survey`), status, secrecy (`open` / `secret`), opens_at, closes_at, quorum (`none` / `percent` / `count` + value), results_visibility (`after_release` / `live`), voter_limit (snapshot from plan at schedule/open; raised on upgrade), released_at, released_by |
| `questions` | id, election_id, position, method_type (GTS id of a voting method), title, description (Markdown, VH-QST-015), method_config_json (validated by the method's schema) |
| `options` | id, question_id, position, label |
| `eligible_groups` | election_id, group_id (Resource Group), include_subgroups |
| `eligibility_snapshot` | election_id, user_id — written once at opening; unique; the turnout denominator |

`kind` chooses words and the defaults of a draft in the web UI; no rule reads it
([ADR-0019](ADR/0019-elections-polls-and-surveys-one-model.md)).

State machine:

| From | Event | To | Effects |
|------|-------|----|---------|
| `draft` | schedule | `scheduled` | validate; licence checks (§10); emit `election.scheduled` |
| `draft` / `scheduled` | open (time or manager) | `open` | **freeze eligibility snapshot** from groups; freeze definition; emit `election.opened {eligible_count}` |
| `open` | close (time or manager) | `closed` | emit `election.closed`; Results Engine reconciles |
| `closed` | release (manager, after reconciliation succeeded) | `released` | emit `election.released` → visible to voters, webhook sent |
| `scheduled` | unschedule | `draft` | emit `election.unscheduled` (frees the active slot) |

Scheduler: one worker per server. Every write names the revision it read
(`UPDATE … WHERE revision = …`), so of two servers, or a server and a manager, exactly one
makes a transition; the other sees a conflict and moves on. No leader election is needed.
The clock opens an election even when nobody in its groups may vote; a manager who tries the
same is told so.

### 7.2 Ballot Box (`vh_ballot_box`)

| Table | Key columns | Notes |
|-------|-------------|-------|
| `participations` | id, election_id, owner_tenant_id, voter_id, accepted_on (date), accepted_at (open ballots only) | the receipt is made from the random id; **unique (election_id, voter_id)** — the database enforces one accepted ballot even under concurrent requests |
| `ballots_open` | id, election_id, owner_tenant_id, voter_id, choices_json | open (non-secret) elections |
| `ballots_pending` | id (UUIDv4), election_id, owner_tenant_id, choices_sealed | running secret elections: choices **encrypted** with a key kept outside the database |
| `ballots_sealed` | id (UUIDv4), election_id, owner_tenant_id, choices_json | secret elections that are over, mixed: **no voter id, no timestamp, no sequence** |
| `voter_counters` | election_id, accepted, voter_limit | conditional increment enforces the plan's voter limit |
| outbox | toolkit-db outbox tables | acceptance events committed with the ballot |

### 7.3 Results Engine (`vh_results`)

| Table | Key columns |
|-------|-------------|
| `processed_events` | event_id — written in the same transaction as the figures (exactly-once effect) |
| `figures` | election_id, owner_tenant_id, phase, eligible and accepted totals, `seq` (monotonic per election, carried by live updates), the compared totals and their outcome, reconciled_at, released_at; a revision guards concurrent changes |
| `turnout_hours` | election_id, hour, accepted |
| `tallies` | election_id, question_id, what the voting method counted (open ballots while voting, secret ones at close) |
| `consumer_groups` | the id of the anonymous consumer group (§17 #6) |
| `evbk_consumer_offsets` | the broker SDK's offsets, committed with the figures |

### 7.4 Notification Manager (`vh_notifications`)

| Table | Key columns |
|-------|-------------|
| `webhooks` | id, owner_tenant_id, name, url, event types, credential_ref (CredStore key; never the secret), enabled |
| `deliveries` | id, webhook_id, event_id, body, status, attempts with their history, response_status, next_attempt_at — visible to auditors |
| `messages` | id, owner_tenant_id, template (invitation / reminder / released), recipient_id (no address), status, due_at |
| `processed_events`, `consumer_groups`, `evbk_consumer_offsets` | as in §7.3 |

### 7.5 Licensing and Product Admin

`vh_licensing.account_plans` (account_id, plan_id, assigned_by, assigned_at, overrides);
`vh_product_admin_audit` (written before the edit is sent, settled with its outcome). Limits themselves live in platform Quota
Enforcement and features in License Enforcement (§10).

---

## 8. Key flows

### 8.1 Cast a ballot

```mermaid
sequenceDiagram
    participant V as Voter (SPA)
    participant G as api-gateway (+ OIDC AuthN)
    participant BB as Ballot Box
    participant EM as Election Manager SDK
    participant Z as AuthZ (RBAC PDP)
    participant M as Method plugin
    participant DB as vh_ballot_box
    V->>G: POST /cf/ballot-box/v1/elections/{id}/ballots (Bearer JWT)
    G->>BB: request + SecurityContext
    BB->>EM: get_for_voting(id), as the voter: in the snapshot? status, window, secrecy, methods
    BB->>Z: PEP: gts.vh.votehub.ballot_box.ballot.v1~ cast (tenant of election)
    BB->>M: validate(choices, method_config)
    BB->>DB: BEGIN
    BB->>DB: INSERT participation — unique violation ⇒ 409 already_voted
    BB->>DB: UPDATE voter_counters … WHERE accepted < voter_limit — 0 rows ⇒ 429
    BB->>DB: INSERT ballots_open | ballots_pending (encrypted)
    BB->>DB: outbox ballot.accepted (open: with choices; secret: no choices, no voter)
    BB->>DB: COMMIT
    BB-->>V: 200 {participation receipt}
```

Errors (canonical): `401` unauthenticated; `404` election not visible (other tenant);
`403 not_eligible` (not in snapshot, or no `voter` role — an admin role alone does not
vote); `409` already voted; `400` `VOTING_CLOSED` (failed precondition, outside the window);
`400` for a ballot that leaves out a question or breaks its method's rules, naming the
question and the rule, never the choice; `429` (voter limit).

A ballot whose request passed the check just before a manager closes the election is still
stored, a moment after the `closed` event. The Results Engine therefore compares its count
with Ballot Box's, not with the events before the close.

### 8.2 Turnout, close, reconcile, release

1. Results Engine consumes `ballot.accepted`; in one transaction it inserts
   `processed_events(event_id)` (conflict ⇒ skip) and increments turnout (and tallies for
   open elections). It then publishes live updates that dashboards receive through Event
   Broker (§8.5) — no polling.
2. On `election.closed`, Results Engine:
   * waits up to ten seconds for the events of the last ballots,
   * for **secret** elections, pulls the sealed ballots from Ballot Box (contract
     `sealed_ballots(election)`, streamed in random order) and counts them with the
     method plugins; if the count of an **open** election differs from Ballot Box's, it
     counts the stored ballots again: they are the record, events only announce them,
   * **reconciles**: its accepted total must equal Ballot Box's participation count and
     (secret) sealed-ballot count; tally sums must equal ballots × questions answered,
   * evaluates **quorum** against `eligible_total` from the snapshot,
   * stores the outcome. A ballot that is announced later clears it, and the election is
     counted again.
3. The manager reviews and **releases**; Election Manager asks Results Engine, in the
   manager's name, whether the totals match (`400` `NOT_RECONCILED` or `RESULTS_MISMATCH`
   otherwise), sets `released`, emits `election.released`.
4. Notification Manager posts the result summary to the tenant's webhook endpoints.

### 8.3 Recovery demo

Stop the Results Engine: `make demo-switch-engine-stop` creates the file that
`results.stop_file` names, and while it exists the engine counts nothing. The engine is part
of the server's process, so the file stands in for stopping its pod. Ballot
Box keeps accepting — acceptances sit in its outbox and in Event Broker. On restart, the
consumer resumes from its committed offset; duplicates (redelivery) hit
`processed_events` and are skipped. The dashboard shows turnout catching up to Ballot
Box's count; reconciliation at close proves no double counting.

An event that never arrives is repaired too: every `sweep_interval_secs` the engine
compares its open elections with Election Manager and Ballot Box and recounts those that
differ. `testing/e2e/events.py` kills the server after a ballot, has every event delivered
again, and checks both. `testing/e2e/scenario.py` plays the demo itself, and
[DEMO.md](DEMO.md) tells how to present it.

### 8.4 Webhook delivery

```mermaid
sequenceDiagram
    participant EB as Event Broker
    participant NM as Notification Manager
    participant CS as CredStore
    participant O as OAGW
    participant R as Bundled receiver
    EB->>NM: election.released (tenant T)
    NM->>NM: endpoints of T subscribed to election.released
    NM->>O: POST url, auth = credential_ref (tenant T)
    O->>CS: resolve credential (tenant-scoped)
    O->>R: POST + signature / bearer, per-tenant rate limit
    R-->>O: 200
    O-->>NM: 200 → delivery recorded
```

**Today** Notification Manager posts the request itself, behind its `Outbound` port, because
OAGW cannot share a process with License Enforcement (PG-01). It reads the secret from
CredStore for each delivery, signs the body with HMAC-SHA-256 (standardwebhooks.com), repeats
failed requests, limits them per organization, and calls only public HTTPS addresses and the
operator's `trusted_origins`. OAGW replaces the port's implementation, nothing else.

Rotating the credential in CredStore changes nothing in VoteHub configuration; the next
delivery uses the new value.

### 8.5 Live dashboards through Event Broker

([ADR-0016](ADR/0016-live-dashboards-via-event-broker.md); PRD VH-LIVE-001…006.)

```mermaid
sequenceDiagram
    participant BB as Ballot Box
    participant EB as Event Broker
    participant RE as Results Engine
    participant UI as Dashboard (SPA)
    UI->>RE: GET /cf/results/v1/elections/{id}/live-state  (figures + seq)
    UI->>EB: POST /v1/subscriptions {anonymous group, interests:[{topic: results.live, types:[turnout_updated, tally_updated], ownership_filter: entire_tenant, filter: CEL subject == id}]}
    UI->>EB: GET /v1/events:sse?subscription=…  (fetch stream, Bearer JWT)
    BB->>EB: ballot.accepted (outbox)
    EB->>RE: ballot_box.accepted (consumer group results.engine)
    RE->>RE: processed_events + counters (one tx); seq++
    RE->>EB: turnout_updated / tally_updated {election, seq, figures} (outbox, coalesced ≤ 4/s per election)
    EB-->>UI: SSE event → apply if seq > loaded seq → chart redraws
```

* **What is streamed**: aggregated figures only — turnout (total, by hour, % of
  eligible, quorum progress) and, for non-secret elections, per-option counts. Never a
  ballot, never a voter (VH-LIVE-004).
* **Who receives what** is decided by the PDP at JOIN, at stream open and on a TTL
  refresh; Event Broker then decides each event from that cached scope, by tenant and
  event type, through the event types' consume permissions. It cannot narrow to an
  election's snapshot or a manager's collections, so per-election narrowing is
  client-side until JOIN filters land (§17 item 6):

  | Event type (suffix after `gts.cf.core.events.event.v1~`) | Consumers |
  |------------|-----------|
  | `vh.votehub.results.turnout_updated.v1~` | election_manager, observer, tenant_admin |
  | `vh.votehub.results.tally_updated.v1~` (non-secret only) | election_manager, observer, tenant_admin |
  | `vh.votehub.results.public_tally_updated.v1~` (only for elections with `live` visibility) | voters of the tenant |
  | `vh.votehub.elections.invited.v1~`, `vh.votehub.results.released_to_voter.v1~` (with `subject_owner` = user) | that user (the PDP limits them to `owner_id`) |

* **Ordering and gaps**: every update carries the election's monotonic `seq`; the SPA
  ignores stale updates and, on reconnect or a gap (`seq` jump > 1 is fine since updates
  are absolute figures), refetches `live-state` and re-JOINs.
* **Coalescing**: Results Engine publishes at most 4 updates per second per election, each
  carrying absolute figures, so 10,000 votes in minutes do not flood browsers.
* **Browser transport**: `GET /v1/events:sse` (Event Broker's `text/event-stream`
  transport) through the api-gateway, opened with `fetch` streaming so the bearer token
  is sent in a header. One subscription per open dashboard tab, anonymous consumer
  group, left on tab close (`DELETE /v1/subscriptions/{id}`) or by session timeout.
* **As built**: a tab has one subscription for everything its user may hear, drops it when
  hidden for a while, and asks `live-state` every five seconds while the stream is down. Managers limited
  to collections get no turnout or tally events and ask `live-state` instead.
* **Interim**: JOIN-time CEL filters and named consumer groups are still being finished
  in Event Broker (gears-rust#5978, #5702). Until filters land, the SPA filters by
  `subject` client-side; access is still enforced per event type and tenant by the PDP.

---

## 9. Secret ballots

([ADR-0006](ADR/0006-secret-ballots.md).) The guarantee is **separation**, not cryptography:

* participation (who voted) and choices (what was chosen) live in different tables with
  no shared key, and sealed ballots have random ids, no voter column, no timestamps;
* until the election is over the choices are encrypted with a key kept outside the database;
  then all ballots of the election are mixed and written anew in one transaction;
* acceptance events for secret elections carry no choices and no voter id beyond what
  turnout needs; choices reach the Results Engine only after close, in random order;
* choices never appear in notifications, logs, traces (VoteHub's tracing layer allow-lists span
  attributes; `toolkit_trace_context` itself only propagates context), audit views or admin resources;
* results with fewer than *k* ballots per breakdown are suppressed (*k* = 3, a deployment setting, PRD VH-ANO-013);
* there is no resubmission at all (PRD D4); for secret ballots it would be impossible anyway, since nothing finds "your" sealed ballot.

Residual risk, stated in the demo: whoever holds both the key and the database (or a backup)
of a running election, or controls the server, could relate voters to choices.

---

## 10. Licensing

The three tiers from the PRD apply per account (top-level tenant):

| | Show of Hands | Town Hall | Referendum |
|---|---|---|---|
| Voters per election | 25 | 200 | 10,000 |
| Active elections (scheduled or open) | 1 | 2 | 10 |
| Secret ballots | — | ✓ | ✓ |

([ADR-0007](ADR/0007-licensing-on-platform-gears.md).)

* `vh-licensing` keeps the **catalog** (`config/licensing.yaml`) and the plan of each
  account, and serves the License page. On assignment it writes:
  * a **License Enforcement** grant for feature `gts.cf.core.lic.res.v1~vh.votehub.elections.secret_ballots.v1~`
    (checked through License Resolver `is_licensed` when an election is scheduled as
    secret),
  * a **Quota Enforcement** allocation quota for `active_elections`: Election Manager
    *debits* one unit on schedule or open-from-draft and *returns* it on close or
    unschedule (allocation charges, not time-bounded leases — elections stay open for
    days). Quota Enforcement refuses to lower a cap below the amount in use, so a
    downgrade sets the cap to `max(new limit, in use)` and lowers it as units return
    (§17 item 9; [arch/licensing.md](arch/licensing.md)).
* `voters_per_election` is snapshotted onto the election at scheduling or opening
  (`voter_limit`) and enforced atomically by Ballot Box (§8.1); a plan upgrade raises the
  limit of the account's scheduled and open elections (Election Manager reads the licence
  again every minute); a downgrade never lowers it (PRD D2, VH-LIC-006).
* Downgrades never delete or close anything.
* `secret_ballots` is checked through License Resolver `is_licensed` on schedule and on
  open-from-draft.

---

## 11. Events

([ADR-0012](ADR/0012-events-and-transactional-outbox.md),
[ADR-0016](ADR/0016-live-dashboards-via-event-broker.md).) Producers commit events
through the toolkit-db transactional outbox; Event Broker validates every payload against
its registered schema; consumers commit offsets and are idempotent by event id.

### 11.1 Topics and event types as GTS types

Topics are instances of `gts.cf.core.events.topic.v1~`; event types are derived schemas
of `gts.cf.core.events.event.v1~`, each bound to one topic with its allowed subject types
and `data` schema. VoteHub ships them as files in
`gears/<name>/vh-<name>/schemas/{types,instances}/` (one JSON per type or instance, like
the `types/` and `instances/` split of gears-rust's task engine schemas) and registers them in **Types Registry** at gear start;
Event Broker reads the registered topics at its start. Event types are immutable: a
change means a new `.v2~`.

| Topic (instance id) | Retention | Event types (`gts.cf.core.events.event.v1~…`) | Subject type | Producer | Consumers |
|---------------------|-----------|-----------------------------------------------|--------------|----------|-----------|
| `gts.cf.core.events.topic.v1~vh.votehub.elections.lifecycle.v1` | 90 d | `vh.votehub.elections.scheduled.v1~`, `vh.votehub.elections.opened.v1~` (eligible_count), `vh.votehub.elections.unscheduled.v1~`, `vh.votehub.elections.closed.v1~`, `vh.votehub.elections.released.v1~` (result summary) | `gts.vh.votehub.elections.election.v1~` | Election Manager | Results Engine, Notification Manager, Product Admin (overview statistics) |
| `gts.cf.core.events.topic.v1~vh.votehub.elections.invitations.v1` | 30 d | `vh.votehub.elections.invited.v1~` (`subject_owner` = voter) | `gts.vh.votehub.elections.election.v1~` | Election Manager | Notification Manager, user SPA (`only_mine`) |
| `gts.cf.core.events.topic.v1~vh.votehub.ballot_box.ballots.v1` | 30 d (topic retention is one fixed duration; reconciliation reads Ballot Box, not the topic) | `vh.votehub.ballot_box.accepted.v1~` (non-secret: choices; secret: none) | `gts.vh.votehub.elections.election.v1~` | Ballot Box | Results Engine |
| `gts.cf.core.events.topic.v1~vh.votehub.results.live.v1` | 1 d | `vh.votehub.results.turnout_updated.v1~`, `vh.votehub.results.tally_updated.v1~`, `vh.votehub.results.public_tally_updated.v1~` | `gts.vh.votehub.elections.election.v1~` | Results Engine | dashboards (SPA) |
| `gts.cf.core.events.topic.v1~vh.votehub.results.outcomes.v1` | 90 d | `vh.votehub.results.reconciled.v1~`, `vh.votehub.results.released_to_voter.v1~` (`subject_owner` = voter) | `gts.vh.votehub.elections.election.v1~` | Results Engine | Election Manager (release gate), Notification Manager, user SPA |
| `gts.cf.core.events.topic.v1~vh.votehub.licensing.plans.v1` | 90 d | `vh.votehub.licensing.plan_changed.v1~` | `gts.cf.core.am.tenant.v1~` | Licensing | Election Manager |

Every event's `subject_tenant` is the election's (or account's) tenant, so a consumer only
receives events of tenants it may access. Consume and produce permissions per event type
are RBAC rules (§6.3), which is how the live-update audiences in §8.5 are enforced.

### 11.2 Consumers

| Consumer group | Gear | Topics |
|----------------------|------|--------|
| `gts.cf.core.events.consumer_group.v1~vh.votehub.results.engine.v1` | Results Engine | ballots, elections.lifecycle |
| `gts.cf.core.events.consumer_group.v1~vh.votehub.notifications.dispatcher.v1` | Notification Manager | elections.lifecycle, elections.invitations, results |
| `gts.cf.core.events.consumer_group.v1~vh.votehub.admin.statistics.v1` | Product Admin | elections.lifecycle |
| `gts.cf.core.events.consumer_group.v1~vh.votehub.elections.manager.v1` | Election Manager | results (reconciled), licensing |
| anonymous, per browser tab | SPA | results.live, elections.invitations, results |

---

## 12. API surface

Base `/cf/<gear>/v1`; JSON; RFC 9457 errors; OData lists; custom actions as
`POST …/{id}:verb`. Every endpoint is the REST projection of a toolkit-contract method.

| Gear | Endpoints |
|------|-----------|
| elections | `GET/POST /elections`, `GET/PATCH/DELETE /elections/{id}`, `POST /elections/{id}:schedule`, `:open`, `:close`, `:release`, `:unschedule`; `GET /elections/{id}/eligibility` (count; list for managers); `GET /me/elections` (eligible, open) |
| ballot-box | `GET /elections/{id}/ballot-form`; `POST /elections/{id}/ballots`; `GET /me/participations` |
| results | `GET /elections/{id}/live-state` (figures + `seq`, the starting point for live updates); `GET /elections/{id}/live` (fallback SSE relay, ADR-0016); `GET /elections/{id}/turnout`; `GET /elections/{id}/results`; `GET /overview`; `POST /elections/{id}/exports` |
| onboarding (public) | `POST /signups` (email + password); `POST /signups/social` (brokered token + organization name); `GET /config` (self-registration on/off, enabled social providers) |
| onboarding (tenant admins) | `POST /invitations`; `POST /github-imports`; `POST /github-imports/{id}/invitations` |
| event broker (platform, used by the SPA; base `/cf/event-broker/v1`) | `POST /consumer-groups` (anonymous), `POST /subscriptions`, `POST /subscriptions/{id}:seek` (`latest`), `GET /events:sse?subscription=…`, `DELETE /subscriptions/{id}` — see [arch/events-and-live-updates.md](arch/events-and-live-updates.md) |
| notifications | `GET/POST/PATCH/DELETE /webhooks`; `POST /webhooks/{id}:test`; `GET /deliveries`; `GET /messages` |
| licensing | `GET /catalog`; `GET/PUT /license` |
| product-admin | `GET /resources` (registry); `GET /resources/{type}?q=`; `GET/PATCH /resources/{type}/{id}`; `GET /overview`; `GET /audit` |

Users, tenants, groups and role assignments use the **platform APIs** of Account
Management, Resource Group and RBAC directly; VoteHub adds no wrapper (Onboarding is the
only VoteHub route that creates users, because it runs before the caller has a tenant).

---

## 13. Frontend

([ADR-0009](ADR/0009-single-spa-four-panels.md), [ADR-0010](ADR/0010-contract-first-apis-and-mock-ui.md).)

* React 19, Vite, TypeScript (strict), Tailwind CSS, shadcn/ui, React Router, TanStack
  Query, React Hook Form + Zod, Recharts (shadcn charts), `oidc-client-ts` for Keycloak
  sign-in, typed client from the gateway's OpenAPI (`openapi-typescript` +
  `openapi-fetch`), in-memory mocks for development without a server (`src/mocks`; not
  MSW, see PLAN §6.1).
* One SPA, four role-gated areas: `/vote/:id`, `/me`, `/admin` (Vote Admin), `/product`
  (Product Admin). Route guards read the caller's roles; the server enforces everything.
* **Vote Admin** screens: elections (builder with method-specific question editors driven
  by each method's JSON schema), eligibility groups, live turnout dashboard, close /
  reconcile / release, collections; users, groups, role assignments, sub-tenants (platform
  APIs); webhooks and delivery history; audit and event history; licence and usage.
* **Product Admin** screens show the admin resources (described in the SPA for now, not yet
  generated from the registry): a list with
  search and filters per resource type, a detail form from the resource's schema,
  read-only fields marked, secrets never shown — the "Django admin" experience — plus
  overview charts (tenants per plan, ballots per day, active elections).
* **Skins** (VH-NFR-UX-005) live in `src/skins/`: the registry names each skin and the
  audiences that may choose it; a skin is CSS variables, rules on `data-slot` attributes
  and two structural choices (shell, election item), so screens never branch on a skin.
  Styles and bundled fonts load only when a skin is used. The voter and admin choices are
  separate and kept in the browser's local storage.
* **Live data**: a `useLiveElection(id)` hook loads `live-state`, joins an Event Broker
  subscription, reads `events:sse` with `@microsoft/fetch-event-source` (bearer header),
  merges updates by `seq` into the TanStack Query cache, and resubscribes with backoff.
  Invitations and releases arrive on the same subscription. Charts
  animate on update; a small "live" indicator shows the stream state.
* **Groups**: Vote Admin → Groups (tree, members, nested groups, role assignment to a
  group) on the Resource Group and RBAC APIs; the election builder's *Send to* step picks
  groups and shows the resolved member count.
* **Sign-up**: `/sign-up` (email, name, organization, password) and
  `/sign-up/organization` (organization name after a first social sign-in) are VoteHub pages; sign-in,
  email confirmation and password reset are Keycloak pages with the VoteHub theme.
* **Text of a question** (VH-QST-015): the API stores and returns Markdown as it was typed.
  The SPA renders it with `react-markdown` and `remark-gfm` in one component
  (`components/common/markdown.tsx`), which ignores raw HTML and addresses with an unsafe
  scheme, opens links in a new tab without a referrer, and shows an image as a link: a
  remote image would tell its host who reads a ballot. Other clients have to follow the same
  rules.
* Mock mode: `VITE_API_<GEAR>=mock|live`; every mock-backed screen shows a `MOCK` badge.
  A build without a mocked gear contains no mocks and no demo data
  ([ADR-0020](ADR/0020-production-frontend-from-the-mock-ui.md)); it leaves out the tenant's
  *Audit* page and *Recent activity*, which have no gear behind them yet.
  The mock includes a fake live stream (timer-driven) with the same event shapes.

---

## 14. Deployment

([ADR-0015](ADR/0015-deployment-profiles.md), [ADR-0008](ADR/0008-postgresql-first.md).)

| Concern | Desktop | Kubernetes |
|---------|---------|------------|
| Processes | `votehub-server` (all gears in-process) | **today**: the same server as one pod. Target: Flight Control pod; IAM, Event Broker, CredStore, OAGW pods; one pod per VoteHub gear (blocked by [PG-11](PLATFORM-GAPS.md#pg-11)) |
| Launcher | `make prod` (no users, generated passwords), `make demo-accounts` (demo users with Keycloak sign-in) or `make demo-switch` (no Keycloak, switch between the demo users): Postgres, Keycloak (realm import), Mailpit, server, web; the demos add OpenBao and an HTTP receiver | Helm chart [`votehub`](../deploy/helm/votehub/README.md) with the same services; `make kind-up` on a local cluster. Target: umbrella chart depending on platform charts |
| Seed | Onboarding loads `config/demo-world.json` (organizations, users, groups, roles, plans, collections, elections and their ballots) at the first start; generated by `make demo-data` around the demo users of `config/demo-data.json`, which `make run` and the tests load | same setting |
| Event Broker | standalone topology (in-process cluster provider, Postgres storage backend) | **today**: as on the desktop. Target: cluster topology: ≥ 2 ingest, ≥ 2 delivery, 1 dispatcher; shared durable backend; Cluster provider |
| Keycloak | container with realm import (VoteHub theme, verify email, forgot password, brute force, GitHub/Google IdPs off unless client ids set, a second realm as demo social provider); SMTP → Mailpit | the same container in the chart; SMTP relay. Target: also the customer's Keycloak |
| Offline | images pulled once; no external calls (CDNs); social login is the one feature that needs the internet | — |
| Observability | logs, OpenTelemetry traces (no ballot choices), metrics, `/health`, `/ready` | same; ServiceMonitors are not built |

---

## 15. Testing and Platform 1.0 criteria

| Level | Covers | Tooling |
|-------|--------|---------|
| Unit | state machine, method plugins (validation, counting), reconciliation math, PEP calls | `cargo test`, 90% coverage gate (C7) |
| DB behaviour | unique participation under concurrency, conditional counters, outbox, processed-events idempotency, one winner per transition | Postgres in containers (`cf-gears-test-containers` is not published yet: §17 item 14) |
| Contract | every SDK contract in-process and over gRPC (C3) | toolkit-contract test harness |
| API e2e | the demo scenario steps 1–9 as tests; tenant isolation on every endpoint; "admin role alone cannot vote"; secret ballots never exposed (API, events, logs, admin) | Python scripts in `testing/e2e` (`make e2e`); the scenario also runs against the launcher and kind |
| UI e2e | panels by role; mock badges | Playwright |
| Resilience | Results Engine stopped during voting (scenario e2e), server killed after a ballot (`events.py`); Event Broker / Flight Control replica failover is open (PG-11) | `testing/e2e` |
| Load | 10,000 voters on one election: cast p95 < 300 ms, vote → chart p95 ≤ 2 s, exact totals | `testing/e2e/load.py` (`make load`, nightly); not k6, so that it can sign voters in and listen to the event stream with the code of the other tests |

## 16. Traceability

| Source | Design |
|--------|--------|
| #6713 demo scenario | §1, §8, §15 |
| #6713 key features: organizations & groups, scoped roles, registered voters only, lifecycle, voting methods, one ballot, live turnout & controlled results, recovery & integrations | §6, §7.1, §8.1, §5 (methods), §7.2, §8.2, §8.3–8.4 |
| #6713 gears usage table | §4, §5 |
| #5448 criteria C2, C3, C4, C7, C8a | §3, §5, §14, §15 |
| PRD VH-DEMO-* (scenario, seed, presenter guide) | §1, §14, §15 |
| PRD VH-ELE-*, VH-QST-*, VH-AUD-*, VH-VOT-* (lifecycle, methods, eligibility, one ballot, quorum) | §5, §7.1, §7.2, §8.1 |
| PRD VH-ANO-* (secret ballots) | §9 |
| PRD VH-RES-* (reconciliation, release, exactly once) | §8.2, §8.3 |
| PRD VH-ROLE-*, VH-AZ-*, VH-COL-* (roles, isolation, collections) | §6.3, §6.6 |
| PRD VH-INT-* (webhooks) | §7.4, §8.4 |
| PRD VH-LIC-* and four panels | §10, §13 |
| PRD VH-LIVE-* (live charts, Event Broker, GTS topics) | §8.5, §11, §13 |
| PRD VH-GRP-* (Resource Group groups, send to groups) | §6.6, §7.1 |
| PRD VH-AUTH-* (self-registration, confirmation, reset, social, invitations) | §6.2, §6.5 |
| PRD VH-DEP-* (desktop and cloud) | §2.2, §14 |

## 17. Open design questions

Each question has an owner who drives it to a decision. "VoteHub maintainers" are the
maintainers of this repository; upstream owners are the maintainers of the named
gears-rust gear, reached through the linked issues. A resolved question stays listed
with its decision.

| # | Question | Owner | Upstream | Needed by | Status |
|---|----------|-------|----------|-----------|--------|
| 1 | RBAC and AM-owned groups land during 1.0: confirm the interim PDP plan (ADR-0004) and the switch-over criteria. RBAC is not in gears-rust yet, and today's authz plugins (static, tenant-resolver based) give tenant isolation but no role matrix, so the interim needs a small VoteHub PDP plugin with a role table (see ADR-0004). Built in phase 6 as `vh-access`; the switch-over criteria are open. | VoteHub maintainers, with the RBAC and Account Management owners | gears-rust#4320, #6334, #6331 | phase 6 (role assignments) | open; tracked in [#18](https://github.com/constructorfabric/gears-demo-votehub/issues/18) |
| 2 | Can License Enforcement and Quota Enforcement express the tiers as designed, or does `vh-licensing` keep its own counters for the demo? (ADR-0007) | VoteHub maintainers, with the License / Quota Enforcement owners | gears-rust#5448 (licensing rows) | phase 6 (`vh-licensing`) | open; tracked in [#19](https://github.com/constructorfabric/gears-demo-votehub/issues/19) |
| 3 | Keycloak realm layout: one realm with organizations vs. realm per top-level tenant. | Account Management owners (Keycloak IdP plugin) | AM Keycloak IdP plugin | phase 6 (sign-in) | **decided for the demo**: one realm (`votehub`), as the phase-0 launcher imports; follow the IdP plugin if it requires otherwise |
| 4 | Resubmission (change vote before close) for open elections? | Product (PRD) | — | — | **resolved**: no resubmission (PRD D4); `allow_resubmission` removed from §7.1 |
| 5 | **Self-service onboarding in AM**: AM is invite-only and its IdP contract cannot create a user with an already-verified email and no password, or link a brokered (social) identity; it also has no hook that sends Keycloak's set-password (execute-actions) email for invitations. VoteHub implements both in `vh-onboarding` behind `SelfSignupIdpV1` (ADR-0018). | VoteHub maintainers file the proposal; Account Management owners decide | gears-rust#6877 | phase 6 (sign-up) | open upstream; works in VoteHub; tracked in [#20](https://github.com/constructorfabric/gears-demo-votehub/issues/20) |
| 6 | **Event Broker consumers**: JOIN filters and per-tab anonymous groups at dashboard scale (hundreds of open tabs); named consumer groups answer `501` today, which also blocks the backend groups of §11.2 (interim: anonymous groups whose ids each gear stores). Without JOIN filters, `public_tally_updated` reaches every voter of the tenant (client-side filtering only); managers limited to collections therefore get no live events and poll; the fallback Results Engine SSE relay enforces both (ADR-0016). | Event Broker owners; VoteHub maintainers own the fallback | gears-rust#5978, #5702 | phase 8 (load test) | open; workarounds in place; tracked in [#21](https://github.com/constructorfabric/gears-demo-votehub/issues/21) |
| 7 | The Vault / OpenBao CredStore plugin is in gears-rust but not published on crates.io; the desktop launcher needs it for webhook credentials (ADR-0014). | CredStore owners | gears-rust#4285, #6268 | phase 7 (Notification Manager) | open; interim: static CredStore plugin on the desktop; tracked in [#22](https://github.com/constructorfabric/gears-demo-votehub/issues/22) |
| 8 | Flight Control is an application in gears-rust, not a published crate or image; the Kubernetes shape needs an image and a Helm chart (ADR-0015). | Flight Control owners | gears-rust#6307 | phase 8 (Helm) | **resolved**: both are public (PG-10); not used until PG-11 is solved |
| 9 | Quota Enforcement refuses a cap below the amount in use (`CAP_BELOW_CONSUMED`), which conflicts with "downgrades are never blocked" (PRD VH-LIC-008). Interim: cap = max(new limit, in use), lowered as units return; ask upstream for a cap that only blocks new debits. | VoteHub maintainers file; Quota Enforcement owners decide | gears-rust#6883 | phase 6 (`vh-licensing`) | open; workaround in arch/licensing.md; tracked in [#19](https://github.com/constructorfabric/gears-demo-votehub/issues/19) |
| 10 | How the context tenant (acting in a faculty) travels from the SPA to the PEP: header or path parameter. `SecurityContext` has no context-tenant field; the PEP sets `context_tenant_id` on the authz request. | VoteHub maintainers, with the API Gateway / AuthZ Resolver owners | gears-rust#6881 | phase 6 (organization switcher) | **decided for VoteHub**: path, query or body, no header |
| 11 | Barrier crossing for product roles: the PEP chooses the barrier mode in the request, so the policy must refuse `ignore` for everyone except product roles on `gts.vh.votehub.admin.*` (ADR-0003). | VoteHub maintainers, with the AuthZ Resolver / RBAC owners | gears-rust#4320 | phase 6 (Product Admin) | done in `vh-access`; open for RBAC; tracked in [#18](https://github.com/constructorfabric/gears-demo-votehub/issues/18) |
| 12 | `only_mine` matches only events whose `subject_tenant` is the caller's own tenant, so an `invited` event for a faculty election does not reach a voter whose home tenant is the university. VoteHub subscribes to the whole subtree and its PDP limits personal events to `owner_id`. | VoteHub maintainers, with the Event Broker owners | gears-rust#6882 | phase 7 (live updates) | **worked around**; open upstream; tracked in [#21](https://github.com/constructorfabric/gears-demo-votehub/issues/21) |
| 13 | Event Broker's server image for the Kubernetes shape (`event-broker-server` is not published). | Event Broker owners | gears-rust#5717 | phase 8 (Helm) | **resolved**: image and chart are public (PG-10); not used until PG-11 is solved |
| 14 | `cf-gears-test-containers` is not published; VoteHub's DB-behaviour tests need it or the plain `testcontainers` crate. | VoteHub maintainers; ToolKit owners for publishing | gears-rust#6887 | phase 7 (DB tests) | open; tracked in [#23](https://github.com/constructorfabric/gears-demo-votehub/issues/23) |
