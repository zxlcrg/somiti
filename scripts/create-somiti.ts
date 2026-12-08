/**
 * Creates a real somiti on a fresh production database: the somiti, its main
 * branch, the first admin user, the default chart of accounts and the fiscal
 * year containing the first business date. Nothing else: no demo entries.
 *
 * Usage (inside the tools container, see deploy/RUNBOOK.bn.md):
 *   pnpm somiti:create --slug amar-somiti --name-en "Amar Somiti" --name-bn "আমার সমিতি" \
 *     --admin-phone 01712345678 --admin-name-bn "রহিম উদ্দিন" --start-date 2027-01-01 --locale bn
 */
import { parseArgs } from "node:util";
import { createDb, resolveTenantSlug } from "../src/db/client";
import { isLocale } from "../src/i18n/config";
import { todayInDhaka } from "../src/lib/dates";
import { formatBdPhone, normalizeBdPhone } from "../src/lib/phone";
import { createTenant } from "../src/modules/tenancy/create-tenant";

const { values } = parseArgs({
  options: {
    slug: { type: "string" },
    "name-en": { type: "string" },
    "name-bn": { type: "string" },
    "admin-phone": { type: "string" },
    "admin-name-en": { type: "string" },
    "admin-name-bn": { type: "string" },
    "start-date": { type: "string" },
    locale: { type: "string", default: "bn" },
  },
});

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

// The owner role: creating a somiti writes rows the app role may not.
const url = process.env.DATABASE_OWNER_URL;
if (!url) fail("DATABASE_OWNER_URL is not set (run this in the migrate container, see the runbook)");

const slug = values.slug?.trim().toLowerCase() ?? "";
if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(slug)) {
  fail("--slug must be 3-32 lowercase letters, digits or dashes, e.g. amar-somiti");
}
if (!values["name-en"] && !values["name-bn"]) fail("give --name-en or --name-bn (or both)");
const phone = normalizeBdPhone(values["admin-phone"] ?? "");
if (!phone) fail("--admin-phone must be a Bangladeshi mobile number, e.g. 01712345678");
if (!values["admin-name-en"] && !values["admin-name-bn"]) fail("give --admin-name-en or --admin-name-bn");
const startDate = values["start-date"] ?? todayInDhaka();
const realDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
if (!realDate(startDate)) {
  fail("--start-date must look like 2027-01-01");
}
const locale = values.locale ?? "bn";
if (!isLocale(locale)) fail("--locale must be bn or en");

const { db, pool } = createDb(url);
try {
  if (await resolveTenantSlug(db, slug)) fail(`a somiti with code "${slug}" already exists`);
  const created = await createTenant(db, {
    slug,
    nameEn: values["name-en"],
    nameBn: values["name-bn"],
    defaultLocale: locale,
    businessDate: startDate,
    admin: { nameEn: values["admin-name-en"], nameBn: values["admin-name-bn"], phone },
  });
  console.log("Somiti created.");
  console.log(`  Somiti code (typed at sign-in): ${slug}`);
  console.log(`  Admin mobile: ${formatBdPhone(phone)}`);
  console.log(`  First business date: ${startDate}`);
  console.log(`  Somiti id: ${created.tenantId}`);
} finally {
  await pool.end();
}
