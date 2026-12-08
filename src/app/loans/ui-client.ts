import type { Locale } from "@/i18n/config";
import type { LoanStatus } from "@/modules/loans/loans";

export const STATUS_ICON: Record<LoanStatus, string> = {
  applied: "📝",
  approved: "✅",
  rejected: "⛔",
  cancelled: "↩️",
  disbursed: "💸",
  closed: "🏁",
  written_off: "🗂️",
};

export const METHOD_ICON = { cash: "💵", bank: "🏦", mobile_wallet: "📱", transfer: "🔁" } as const;

/** "12%" or "12.5%", in the page's digits. */
export function percent(bp: number, locale: Locale): string {
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  const text = frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
  return `${locale === "bn" ? text.replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]!) : text}%`;
}
