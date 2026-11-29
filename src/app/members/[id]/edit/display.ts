import type { Locale } from "@/i18n/config";
import { toBanglaDigits } from "@/lib/digits";
import { formatDate } from "@/lib/format";
import { formatBdPhone } from "@/lib/phone";

/** The fields a member edit can change, in form order. */
export const EDIT_FIELDS = [
  "nameEn",
  "nameBn",
  "guardianRelation",
  "guardianNameEn",
  "guardianNameBn",
  "phone",
  "address",
  "nid",
  "dateOfBirth",
  "commLocale",
] as const;
export type EditFieldName = (typeof EDIT_FIELDS)[number] | "branchId";

/** Fields that identify the person; changing one needs a reason (as in modules/members/edit.ts). */
export const IDENTITY = new Set<string>(["nameEn", "nameBn", "guardianRelation", "guardianNameEn", "guardianNameBn", "nid", "dateOfBirth"]);

type Translate = (key: string) => string;

/**
 * A stored value as a reader sees it: phone grouped, dates in words,
 * codes by name, digits in the reader's script. null for an empty value.
 */
export function displayValue(field: string, value: string | null | undefined, locale: Locale, t: Translate): string | null {
  // The somiti default is a choice, not an empty value.
  if (field === "commLocale" && !value) return t("form.somitiDefault");
  if (value === null || value === undefined || value === "") return null;
  const digits = (s: string) => (locale === "bn" ? toBanglaDigits(s) : s);
  switch (field) {
    case "phone":
      return digits(formatBdPhone(value));
    case "dateOfBirth":
      return /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDate(value, locale) : value;
    case "guardianRelation":
      return value === "husband" || value === "father" ? t(`form.${value}`) : value;
    case "commLocale":
      return value === "en" || value === "bn" ? t(`languages.${value}`) : value;
    case "nid":
      return digits(value);
    default:
      return value;
  }
}
