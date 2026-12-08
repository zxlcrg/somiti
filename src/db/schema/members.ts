import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appUser, branch, localeEnum, tenant } from "./tenancy";

export const memberStatusEnum = pgEnum("member_status", ["active", "exited", "deceased"]);
export const nomineeRelationEnum = pgEnum("nominee_relation", [
  "spouse",
  "son",
  "daughter",
  "father",
  "mother",
  "brother",
  "sister",
  "other",
]);
export const guardianRelationEnum = pgEnum("guardian_relation", ["father", "husband"]);

/**
 * A person admitted to the somiti. Only admitted members may hold savings
 * (Cooperative Societies Rules), so savings accounts and loans hang off this.
 *
 * Names are kept in both scripts, as KYC papers use them; at least one is
 * required. The NID is stored encrypted (src/modules/members/nid.ts) with a
 * keyed hash so a duplicate can be refused without decrypting anything.
 * Members are never deleted: exit and death are statuses.
 */
export const member = pgTable(
  "member",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    branchId: uuid("branch_id").notNull(),
    /** Each somiti numbers its own members from 1. */
    memberNo: integer("member_no").notNull(),
    nameEn: text("name_en"),
    nameBn: text("name_bn"),
    guardianRelation: guardianRelationEnum("guardian_relation"),
    guardianNameEn: text("guardian_name_en"),
    guardianNameBn: text("guardian_name_bn"),
    /** +8801XXXXXXXXX; where SMS receipts go. */
    phone: text("phone").notNull(),
    nidCipher: text("nid_cipher"),
    nidHash: text("nid_hash"),
    /** For showing "•••• 1234" without decrypting. */
    nidLast4: text("nid_last4"),
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    address: text("address"),
    /** Language of this member's SMS, receipts and passbook. NULL means the somiti default. */
    commLocale: localeEnum("comm_locale"),
    admissionDate: date("admission_date", { mode: "string" }).notNull(),
    status: memberStatusEnum("status").notNull().default("active"),
    /**
     * Bumped by the database (drizzle/0050) whenever a profile field changes;
     * the edit form sends back the revision it showed, so two people editing
     * at once can't silently overwrite each other.
     */
    revision: integer("revision").notNull().default(0),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("member_tenant_id_id").on(t.tenantId, t.id),
    unique("member_tenant_member_no").on(t.tenantId, t.memberNo),
    unique("member_tenant_nid_hash").on(t.tenantId, t.nidHash),
    foreignKey({
      name: "member_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }),
    foreignKey({
      name: "member_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    index("member_tenant_phone").on(t.tenantId, t.phone),
    check("member_has_name", sql`${t.nameEn} IS NOT NULL OR ${t.nameBn} IS NOT NULL`),
    check("member_no_positive", sql`${t.memberNo} > 0`),
    check("member_revision_not_negative", sql`${t.revision} >= 0`),
    check(
      "member_nid_complete",
      sql`(${t.nidCipher} IS NULL) = (${t.nidHash} IS NULL) AND (${t.nidCipher} IS NULL) = (${t.nidLast4} IS NULL)`,
    ),
  ],
);

/**
 * Who receives a member's savings if the member dies, and in what share.
 *
 * A member's nominees are saved as one set: the previous set is marked
 * removed (never deleted) and the new one inserted, so earlier nominations
 * stay on record. The active shares of a member always total 100% or 0%,
 * checked at commit by a constraint trigger (drizzle/0007).
 *
 * share_bp is in basis points: 10000 = 100%. A nominee under 18 needs a
 * guardian, named in either script.
 */
export const nominee = pgTable(
  "nominee",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    memberId: uuid("member_id").notNull(),
    nameEn: text("name_en"),
    nameBn: text("name_bn"),
    relation: nomineeRelationEnum("relation").notNull(),
    phone: text("phone"),
    nidCipher: text("nid_cipher"),
    nidHash: text("nid_hash"),
    nidLast4: text("nid_last4"),
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    minorGuardianNameEn: text("minor_guardian_name_en"),
    minorGuardianNameBn: text("minor_guardian_name_bn"),
    shareBp: integer("share_bp").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedBy: uuid("removed_by"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [
    unique("nominee_tenant_id").on(t.tenantId, t.id),
    foreignKey({
      name: "nominee_member_fk",
      columns: [t.tenantId, t.memberId],
      foreignColumns: [member.tenantId, member.id],
    }),
    foreignKey({
      name: "nominee_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    foreignKey({
      name: "nominee_removed_by_fk",
      columns: [t.tenantId, t.removedBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    index("nominee_tenant_member").on(t.tenantId, t.memberId),
    check("nominee_has_name", sql`${t.nameEn} IS NOT NULL OR ${t.nameBn} IS NOT NULL`),
    check("nominee_share_range", sql`${t.shareBp} BETWEEN 1 AND 10000`),
    check("nominee_removed_together", sql`(${t.removedAt} IS NULL) = (${t.removedBy} IS NULL)`),
    check(
      "nominee_nid_complete",
      sql`(${t.nidCipher} IS NULL) = (${t.nidHash} IS NULL) AND (${t.nidCipher} IS NULL) = (${t.nidLast4} IS NULL)`,
    ),
  ],
);

/** Raw bytes in Postgres (bytea), as a Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * A member's photo, for KYC and the passbook. Stored in the database so it
 * shares the tenant isolation, backups and audit trail of the rest of the
 * record. The browser crops and compresses it (about 50 KB); the server
 * checks the bytes really are an image and caps the size.
 *
 * One current photo per member. Replacing or removing one marks it
 * removed, never deletes it, so earlier KYC photos stay on record.
 */
export const memberPhoto = pgTable(
  "member_photo",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    memberId: uuid("member_id").notNull(),
    contentType: text("content_type").notNull(),
    bytes: bytea("bytes").notNull(),
    byteSize: integer("byte_size").notNull(),
    /** SHA-256 of the bytes; doubles as the cache-busting version in photo URLs. */
    sha256: text("sha256").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedBy: uuid("removed_by"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: "member_photo_member_fk",
      columns: [t.tenantId, t.memberId],
      foreignColumns: [member.tenantId, member.id],
    }),
    foreignKey({
      name: "member_photo_created_by_fk",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    foreignKey({
      name: "member_photo_removed_by_fk",
      columns: [t.tenantId, t.removedBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    uniqueIndex("member_photo_one_current")
      .on(t.tenantId, t.memberId)
      .where(sql`${t.removedAt} IS NULL`),
    check("member_photo_type", sql`${t.contentType} IN ('image/jpeg', 'image/png', 'image/webp')`),
    check("member_photo_size", sql`${t.byteSize} BETWEEN 1 AND 512000 AND ${t.byteSize} = octet_length(${t.bytes})`),
    check("member_photo_removed_together", sql`(${t.removedAt} IS NULL) = (${t.removedBy} IS NULL)`),
  ],
);

/**
 * One saved change to a member's profile: who, when, from which device and
 * why. Written only by the member_record_edit trigger (drizzle/0050) when a
 * profile column of member changes, so the history can't be skipped; the app
 * may read it but not write it. Append-only.
 *
 * revision is the member's revision after the change, so the rows of one
 * member read as an unbroken 1, 2, 3, ... sequence.
 */
export const memberEdit = pgTable(
  "member_edit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    memberId: uuid("member_id").notNull(),
    revision: integer("revision").notNull(),
    reason: text("reason"),
    changedBy: uuid("changed_by").notNull(),
    device: text("device"),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("member_edit_tenant_id_id").on(t.tenantId, t.id),
    unique("member_edit_member_revision").on(t.tenantId, t.memberId, t.revision),
    foreignKey({
      name: "member_edit_member_fk",
      columns: [t.tenantId, t.memberId],
      foreignColumns: [member.tenantId, member.id],
    }),
    foreignKey({
      name: "member_edit_changed_by_fk",
      columns: [t.tenantId, t.changedBy],
      foreignColumns: [appUser.tenantId, appUser.id],
    }),
    check("member_edit_revision_positive", sql`${t.revision} > 0`),
    check("member_edit_reason_length", sql`char_length(${t.reason}) <= 500`),
    check("member_edit_device_length", sql`char_length(${t.device}) <= 200`),
    index("member_edit_tenant_changed_at").on(t.tenantId, t.changedAt),
    index("member_edit_tenant_changed_by").on(t.tenantId, t.changedBy),
  ],
);

/**
 * The fields one edit changed, old and new value as text (dates ISO, phone
 * +880..., enums by code). The NID is never stored here: its values are the
 * masked "•••• 1234" form. A NULL value means the field was empty.
 */
export const memberEditField = pgTable(
  "member_edit_field",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id),
    editId: uuid("edit_id").notNull(),
    field: text("field").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
  },
  (t) => [
    primaryKey({ name: "member_edit_field_pk", columns: [t.tenantId, t.editId, t.field] }),
    foreignKey({
      name: "member_edit_field_edit_fk",
      columns: [t.tenantId, t.editId],
      foreignColumns: [memberEdit.tenantId, memberEdit.id],
    }),
    index("member_edit_field_tenant_field").on(t.tenantId, t.field),
    check(
      "member_edit_field_known",
      sql`${t.field} IN ('name_en', 'name_bn', 'guardian_relation', 'guardian_name_en', 'guardian_name_bn', 'phone', 'nid', 'date_of_birth', 'address', 'comm_locale', 'branch_id')`,
    ),
    // A replaced NID may keep its last four digits, so its masked values may match.
    check("member_edit_field_changed", sql`${t.field} = 'nid' OR ${t.oldValue} IS DISTINCT FROM ${t.newValue}`),
  ],
);
