import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { journalEntry } from "./ledger";
import { member } from "./members";
import { appUser, tenant } from "./tenancy";

/**
 * "opening" carries a holding over from the somiti's records before this system; it has no payment.
 * "refund" pays a member's share capital back when they leave (members/exits.ts); it counts against the holding.
 */
export const shareTxnKindEnum = pgEnum("share_txn_kind", ["purchase", "opening", "refund"]);
/** How money moved. "transfer" is a move inside the books with no cash, such as a death settlement moving savings to the nominees' payable account. */
export const paymentMethodEnum = pgEnum("payment_method", ["cash", "bank", "mobile_wallet", "transfer"]);

/**
 * Shares a member buys. The money is a journal entry (Dr cash, bank or
 * wallet; Cr share capital, on the member's line); this row adds what the
 * ledger doesn't hold: how many shares, at what price. Holdings are the
 * sum of these rows, leaving out any whose entry was reversed.
 *
 * Append-only, like the ledger itself.
 */
export const shareTransaction = pgTable(
  "share_transaction",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    memberId: uuid("member_id").notNull(),
    kind: shareTxnKindEnum("kind").notNull(),
    shares: integer("shares").notNull(),
    /** Price per share at the time, in paisa. */
    price: bigint("price", { mode: "bigint" }).notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    /** Null only for an opening holding, which nobody paid in through the system. */
    paymentMethod: paymentMethodEnum("payment_method"),
    /** Bank slip or bKash/Nagad transaction ID. */
    paymentRef: text("payment_ref"),
    journalEntryId: uuid("journal_entry_id").notNull(),
    businessDate: date("business_date", { mode: "string" }).notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("share_transaction_entry").on(t.tenantId, t.journalEntryId),
    foreignKey({
      name: "share_transaction_member_fk",
      columns: [t.tenantId, t.memberId],
      foreignColumns: [member.tenantId, member.id],
    }),
    foreignKey({
      name: "share_transaction_entry_fk",
      columns: [t.tenantId, t.journalEntryId],
      foreignColumns: [journalEntry.tenantId, journalEntry.id],
    }),
    foreignKey({
      name: "share_transaction_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    index("share_transaction_member").on(t.tenantId, t.memberId),
    check("share_transaction_shares", sql`${t.shares} BETWEEN 1 AND 100000`),
    check("share_transaction_price", sql`${t.price} > 0`),
    // A refund repays the capital actually paid in, which needn't be shares x today's price.
    // Compared as text: a new enum value can't be used in the migration that adds it.
    check("share_transaction_amount", sql`${t.kind}::text = 'refund' OR ${t.amount} = ${t.shares}::bigint * ${t.price}`),
    check("share_transaction_opening_unpaid", sql`(${t.kind} = 'opening') = (${t.paymentMethod} IS NULL)`),
    check(
      "share_transaction_wallet_ref",
      sql`${t.paymentMethod} <> 'mobile_wallet' OR length(trim(${t.paymentRef})) > 0`,
    ),
  ],
);
