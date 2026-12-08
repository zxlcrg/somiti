# Somiti

Savings and loan management for cooperative somitis: members, savings, loans,
double-entry accounting and year-end, for one somiti first and many later.

The design is in the architecture review (Claude Docs: "Somiti Architecture
Review"). This repository follows its milestones; this is M1, the foundation
and ledger core.

## How the money side works

Every money event is one balanced journal entry. Balances and reports are
computed from journal lines and never edited by hand.

| Rule | Where it is enforced |
| --- | --- |
| Debits equal credits, at least two lines | Deferred constraint trigger at commit, plus the service |
| Each line is one positive debit or credit, in paisa (`bigint`) | `CHECK` constraint |
| Posted entries never change | No `UPDATE`/`DELETE` grant for the app; a trigger blocks them even for the owner |
| Lines can't be added to an entry later | Trigger compares the entry's creating transaction |
| Mistakes are fixed by a reversal, at most once per entry | `reverses_id` with a unique index |
| No posting on a closed day, after the business date, or outside an open fiscal year | `BEFORE INSERT` trigger on `journal_entry` |
| Closed days and periods stay closed | Triggers on `tenant` and `fiscal_period` |
| A retried or double-synced request posts once | `idempotency_key` table, keyed per somiti |
| One somiti never sees another's rows | Postgres row-level security on every table, forced for the owner too |

The app connects as `somiti_app`, which owns nothing and cannot bypass RLS.
Migrations run as `somiti_owner`. App code reaches the database only through
`withTenant()` in `src/db/client.ts`, which sets the tenant for one
transaction. ESLint blocks bare `pg` imports and writes to journal tables
outside `src/modules/ledger`.

## Language

English is the default and Bangla is one click away. Strings live in
`messages/en.json` and `messages/bn.json`; CI fails when they drift apart.
Amounts use lakh/crore grouping in both languages and Bangla digits in Bangla
(`src/lib/format.ts`), and amount inputs accept either script
(`parseTaka` in `src/lib/money.ts`). Tenant data such as account names is
stored as `name_en` and `name_bn`, with Bangla collation for sorting.

## Running it

Step-by-step guides in Bangla (new PC on Windows, Linux or Mac, server
deployment, `.env`, database, tests, common problems) are in
[`docs/`](docs/README.md).

Needs Node 22 or 24 (not 25+, which drops corepack), pnpm via `corepack enable`,
and Docker for Postgres 16.

```sh
pnpm install
docker compose up -d db          # Postgres with the two roles (docker/postgres/init.sql)
cp .env.example .env
pnpm db:migrate                  # as somiti_owner
pnpm db:seed                     # optional: a demo somiti with a few entries
pnpm dev
```

To open `pnpm dev` from a phone on the same Wi-Fi, start it with
`DEV_ORIGINS=<this PC's LAN IP>`.

Or run everything with `docker compose up --build` (set `AUTH_SECRET`,
`MEMBER_DATA_KEY` and `SMS_CONSOLE=1` in `.env` first; the container runs in
production mode).

## Signing in

Staff and members sign in with their somiti code and mobile number, then a
six-digit code sent by SMS. There is no password.

- Until the SMS gateway arrives (M2), codes are printed in the terminal running
  `pnpm dev` and, in development only, in the browser console. After
  `pnpm db:seed`, sign in at `/sign-in` with somiti code `demo` and mobile
  `01700-000000`.
- A code lasts 5 minutes and locks after 5 wrong tries. A new code can be sent
  once a minute, at most 5 an hour. Only an HMAC of each code is stored.
- The answer never reveals whether a number is registered.
- The session cookie is httpOnly and holds a random token; the database keeps
  only its SHA-256. Sessions last 30 days, end at sign-out, and stop working
  when the user is deactivated.
- Before sign-in there is no tenant, so a narrow policy (`tenant_by_slug` in
  `drizzle/0003`) lets the app see only the somiti whose exact code was typed.
- All expiry and cooldown checks use the database clock.

Code: `src/modules/auth/`, pages in `src/app/sign-in/` and `src/app/dashboard/`,
tests in `tests/auth.test.ts`.

## Members

`/members` lists the somiti's members, `/members/new` admits one and
`/members/<id>` shows the record. The secretary, president and admin can admit;
other staff can look members up.

- Each somiti numbers its members from 1, with no gaps; simultaneous
  admissions take turns for the next number.
- Names are kept in English and Bangla, plus the father's or husband's name in
  both. At least one script is required. Search matches part of a name in
  either script (pg_trgm), a member number or part of a phone number, and
  Bangla lists sort with the `bn-x-icu` collation.
- The NID is encrypted with AES-256-GCM (`MEMBER_DATA_KEY`). A keyed hash
  refuses a duplicate NID within a somiti, and screens only ever show the last
  four digits.
- Each member has a communication language for SMS and receipts, separate
  from the staff member's screen language.
- Members are never deleted: exit and death are statuses. `member_no` and the
  admission record can't be changed, and every admission is in the audit log.
- `journal_line.member_id` now points at a real member.

### Editing a member

"Edit details" on a member's page (`/members/<id>/edit`) corrects names,
father's or husband's name, mobile, address, NID, birth date and SMS language.
The secretary, president and admin can edit; only active members.

- Member number, admission date and every money record never change, so an
  edit can't move a balance.
- The database writes the history itself (`member_edit` and
  `member_edit_field`, drizzle/0050): who, when, from which device, why, and
  the old and new value of each field. The app can only read it, it is
  append-only, and an update that doesn't name its user fails (SM022). The NID
  appears there only as its last four digits.
- Changing a name, guardian, NID or birth date needs a reason; contact details
  don't. A wrong NID can be removed.
- `member.revision` counts edits; a form saved after someone else's save is
  refused instead of overwriting it.
- Data fixes run by hand must set `app.tenant_id`, `app.user_id` (a real
  admin) and `app.edit_reason` first, so they show in the history too (see
  `docs/04-database.md`).

### Editing a loan product

"Edit" on a product card (`/loans/products/<id>/edit`) changes a product's
names and terms: method, rate, rhythm, limits, fee, late fine, early
settlement rebate, charge word, allocation order and guarantors needed. The
secretary, president and admin can edit.

- Edits apply to new applications only. Every term is copied onto the loan
  when the member applies (now including the charge word), and the database
  keeps those copies frozen, so running loans and waiting applications never
  move. The code never changes.
- The database writes the history (`loan_product_edit` and
  `loan_product_edit_field`, drizzle/0052), with values as stored (paisa,
  basis points), and records switching a product off or on there too. An
  update that doesn't name its user fails (SM022).
- Each loan records `product_revision`, the product revision it was made
  under. A new loan whose copied terms don't match the product fails (SM023),
  so a revision always names the terms the loan really has.
- Changing a money rule needs a reason; a rename doesn't. A form saved after
  someone else's save is refused (`loan_product.revision`).

### Nominees

Who receives a member's savings if the member dies, on the member's page and
at `/members/<id>/nominees`.

- Each nominee has a name in either script, a relationship, a share and,
  optionally, phone, NID (encrypted like members') and date of birth. A
  nominee under 18 needs a guardian.
- Shares are basis points (10000 = 100%). A member's active shares total
  exactly 100% or 0%. The app checks this, and a deferred constraint trigger
  (`drizzle/0007`, SQLSTATE SM008) enforces it at commit.
- Nominees are saved as one set: the previous set is marked removed, never
  deleted or edited (SM009, and no UPDATE grant beyond `removed_at`/`removed_by`),
  so earlier nominations stay on record. A kept nominee keeps its NID
  without retyping it, and saving the same set again changes nothing. Every
  change is in the audit log, without NIDs.
- Only the roles that admit members can change nominees, and only while the
  member is active.

### Photos

A member's photo, for KYC and the passbook. Staff who manage members click the
avatar on the member's page to take one with the webcam (or the phone's
camera) or upload one, then drag and zoom to crop it.

- The browser crops to 512×512 and compresses to JPEG, about 50 KB, before
  upload. The server accepts only real JPEG, PNG or WebP files, judged by
  their first bytes, up to 500 KB.
- Photos are stored in Postgres (`member_photo`, bytea), so they share the
  tenant isolation, backups and audit trail of the rest of the record. One
  photo is current per member; a replaced or removed photo stays on record
  (SM009, no DELETE).
- `/members/<id>/photo?v=<version>` serves it to signed-in staff of the same
  somiti only, with `nosniff` and a sandboxing CSP. The version is the
  start of the SHA-256, so a URL can be cached for good.

### Shares

A member's stake in the somiti, on the member's page and at
`/members/<id>/shares/new`.

- The share price is a somiti setting (`tenant.share_price`, ৳100 by
  default until the bylaws say otherwise).
- A purchase posts one entry through the ledger: Dr Cash in hand, Bank or
  Mobile wallet, Cr Share capital on the member's line (source
  `share_purchase`), so every ledger rule applies. Its voucher number is the
  receipt number. bKash/Nagad payments need the transaction ID.
- `share_transaction` records the count and price next to the entry. It is
  append-only like the ledger (0001's `forbid_change`, no UPDATE/DELETE
  grant). Holdings are the sum of these rows, leaving out any whose entry was
  reversed in the ledger.
- Each form carries an idempotency key, so a double click or a retry posts
  once.
- Taking money is the cashier's job; the architecture keeps admin and
  president out of posting. One person may hold several roles (the demo
  admin is also the cashier).

### Exit

A member leaving the somiti, from the member's page and
`/members/<id>/exit`.

- Exit is a settlement, so it takes two officers who manage members: one
  enters the request (reason, how to pay), and a different one approves or
  rejects it. Only the officer who asked can withdraw it. A badge on Members
  shows requests waiting for you.
- Approval pays back the share capital (source `member_exit`; a `refund`
  row in `share_transaction`) and every savings balance, one entry per
  account, which is also that account's last passbook line. It then closes
  the accounts and marks the member `exited`. `member_exit_payout` links the
  entries to the exit. Amounts are worked out at approval, so deposits made
  after the request are paid out too.
- A member with a savings withdrawal still waiting for a decision can't
  leave. Loans arrive in M3; their "no unpaid loan or active guarantee" check
  goes into `exitBlockers()`.
- Requests are never deleted, and only the decision changes (SM020). Closed
  savings accounts can't reopen (SM009).

Death settlement to nominees comes next. Code: `src/modules/members/`, pages
in `src/app/members/`, tests in `tests/members.test.ts`,
`tests/nominees.test.ts`, `tests/photos.test.ts`, `tests/shares.test.ts` and
`tests/exits.test.ts`.

Tests need a Postgres superuser to create the `somiti_test` database
(defaults to `postgres:postgres@localhost`; override with `TEST_ADMIN_URL`):

```sh
pnpm test
```

## Settings

`/settings`, for admins only, under "Admin" in the menu.

- **Somiti:** names in English and Bangla, the default language new people
  start in, and the share price (new purchases only; past ones keep their
  price). It also shows the somiti code staff type at sign-in, the business
  date and the fiscal year.
- **Staff:** everyone who can sign in, with their roles. An admin can add
  people (name, mobile number, one or more roles), change them, and switch
  their access off or back on. Switching someone off ends their sessions at
  once; their past work stays theirs in the books.
- A somiti can't lock itself out: you can't remove your own admin role or
  switch yourself off, and the last active admin always stays. Staff changes
  take turns (an advisory lock), so two admins can't remove each other at
  the same moment.
- Every change goes to the audit log (`settings.somiti.update`,
  `settings.staff.*`).

Code: `src/modules/tenancy/settings.ts`, page in `src/app/settings/`, tests in
`tests/settings.test.ts`.

## Financial statements

`/balance-sheet` and `/income-statement`, for officers who can see the
books (under Accounts in the menu, and as tabs on the books pages). Both
are worked out from journal lines, like the trial balance, so they always
agree with it.

- **Balance sheet** on any date: assets on one side, liabilities and equity
  on the other, with a check that they are equal. Until the year is closed
  (M5), the year's income less expenses shows under equity as "surplus this
  year (not yet closed)". A bar shows how the assets are made up.
- **Income statement** for any period, defaulting to the fiscal year so far,
  with quick buttons for this month, last month, this and last fiscal year.
  It shows income and expenses per account and the surplus or deficit.
- Both print cleanly.

Code: `balanceSheet` and `incomeStatement` in
`src/modules/ledger/reports.ts`; tests in `tests/financial-statements.test.ts`.

## Layout

```
drizzle/                     migrations (0001 holds triggers, RLS and grants)
messages/                    en and bn UI strings
src/db/                      schema, withTenant, migration runner
src/modules/ledger/          posting service, reversals, periods, trial balance, default chart
src/modules/tenancy/         new somiti setup, somiti settings and staff
src/modules/auth/            SMS-code sign-in and sessions
src/modules/members/         admission, KYC, search, nominees, photos, shares
src/modules/audit/           append-only audit log
src/lib/                     money, rounding, digits, dates, formatting
tests/                       ledger invariants, RLS isolation, sign-in, members, nominees, photos, shares, money and i18n
```

## Still to check with an accountant (M0)

- The default chart of accounts and its Bangla names (`src/modules/ledger/default-chart.ts`).
- The rounding rule: half away from zero (`mulDivRound` in `src/lib/money.ts`).
