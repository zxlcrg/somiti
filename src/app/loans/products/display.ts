import type { Locale } from "@/i18n/config";
import { toBanglaDigits, toLatinDigits } from "@/lib/digits";
import { formatInteger, formatTaka } from "@/lib/format";
import { parseTaka } from "@/lib/money";
import { cleanText } from "@/lib/text";
import { parsePercent } from "@/modules/loans/percent";
import { percent } from "../ui-client";

/** The loan product form's fields, in the order the form shows them. */
export const PRODUCT_FIELDS = [
  "method",
  "frequency",
  "chargeLabel",
  "allocation",
  "guarantors",
  "nameEn",
  "nameBn",
  "rate",
  "minAmount",
  "maxAmount",
  "maxInstallments",
  "fee",
  "lateFine",
  "rebate",
] as const;
export type ProductField = (typeof PRODUCT_FIELDS)[number];
export type ProductValues = Record<ProductField, string>;

/** Names are labels; every other field is a money rule and needs a reason to change. */
export const NAME_ONLY: ReadonlySet<string> = new Set(["nameEn", "nameBn"]);

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * A form value as the server will store it, so the form counts exactly the
 * changes the server will: "12" and "12.00" are the same rate, "1,000" and
 * "১০০০" the same amount, blank fee and "0" the same nothing.
 */
export function canonical(field: ProductField, raw: string): string {
  const v = raw.trim();
  switch (field) {
    case "nameEn":
    case "nameBn":
      return cleanText(raw);
    case "rate":
      return v ? String(parsePercent(v, 10_000) ?? v) : "";
    case "fee":
    case "rebate":
      return v ? String(parsePercent(v, 10_000) ?? v) : "0";
    case "minAmount":
    case "maxAmount":
    case "lateFine":
      return v ? (parseTaka(v)?.toString() ?? v) : "";
    case "maxInstallments": {
      const n = toLatinDigits(v);
      return /^\d+$/.test(n) ? String(Number(n)) : v;
    }
    case "guarantors":
      return toLatinDigits(v) || "0";
    default:
      return v;
  }
}

/** Stored terms (paisa, basis points) as the form types them. */
export function formValues(
  p: {
  nameEn: string;
  nameBn: string | null;
  method: string;
  frequency: string;
  chargeLabel: string;
  allocation: string;
  guarantors: number;
  rateBp: number;
  minAmount: bigint;
  maxAmount: bigint;
  maxInstallments: number;
  processingFeeBp: number;
  lateFine: bigint | null;
  settlementRebateBp: number;
  },
  locale: Locale = "en",
): ProductValues {
  // In the page's digits, amounts grouped the local way (১,০০,০০০), so the boxes read like what is typed.
  const digits = (s: string) => (locale === "bn" ? toBanglaDigits(s) : s);
  const pct = (bp: number) => (bp === 0 ? "" : digits((bp / 100).toString()));
  const taka = (paisa: bigint) =>
    paisa % 100n === 0n ? formatInteger(paisa / 100n, locale) : digits((Number(paisa) / 100).toFixed(2));
  return {
    nameEn: p.nameEn,
    nameBn: p.nameBn ?? "",
    method: p.method,
    frequency: p.frequency,
    chargeLabel: p.chargeLabel,
    allocation: p.allocation,
    guarantors: String(p.guarantors),
    rate: digits((p.rateBp / 100).toString()),
    minAmount: taka(p.minAmount),
    maxAmount: taka(p.maxAmount),
    maxInstallments: digits(String(p.maxInstallments)),
    fee: pct(p.processingFeeBp),
    lateFine: p.lateFine ? taka(p.lateFine) : "",
    rebate: pct(p.settlementRebateBp),
  };
}

/**
 * A value as a reader would say it: "12% a year", "৳5,000", "None". Takes the
 * canonical stored form (basis points, paisa, enum names), so the edit form
 * and the history show the same words.
 */
export function showStored(field: ProductField | "active", stored: string | null, locale: Locale, t: T, chargeWord: string): string {
  const none = t("productEdit.none");
  if (stored === null || stored === "") return field === "nameBn" ? t("productEdit.empty") : none;
  const digits = (s: string) => (locale === "bn" ? toBanglaDigits(s) : s);
  switch (field) {
    case "method":
      return t(`method.${stored}`);
    case "frequency":
      return t(`frequency.${stored}`);
    case "chargeLabel":
      return t(`chargeLabel.${stored}`);
    case "allocation":
      return t(`allocation.${stored}`, { charge: stored === "principal_first" ? chargeWord.toLowerCase() : chargeWord });
    case "guarantors":
      return stored === "0" ? t("productForm.noGuarantors") : formatInteger(Number(stored), locale);
    case "active":
      return stored === "true" ? t("productEdit.on") : t("products.off");
    case "rate":
      return /^\d+$/.test(stored) ? `${percent(Number(stored), locale)} ${t("productEdit.aYear")}` : digits(stored);
    case "fee":
    case "rebate":
      return stored === "0" ? none : /^\d+$/.test(stored) ? percent(Number(stored), locale) : digits(stored);
    case "minAmount":
    case "maxAmount":
    case "lateFine":
      return /^\d+$/.test(stored) ? formatTaka(BigInt(stored), locale) : digits(stored);
    case "maxInstallments":
      return /^\d+$/.test(stored) ? formatInteger(Number(stored), locale) : digits(stored);
    default:
      return stored;
  }
}
