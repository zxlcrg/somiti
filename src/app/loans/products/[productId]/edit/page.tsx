import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getAppDb, withTenant } from "@/db/client";
import { primaryName } from "@/lib/names";
import { canManageLoanProducts, getLoanProduct, loanProductEditHistory } from "@/modules/loans";
import { requireUser } from "../../../../auth";
import { pageLocale } from "../../../../books";
import { formValues } from "../../display";
import { LoanProductForm } from "../../new/product-form";
import { ProductHistory } from "../history";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("loans.productEdit");
  return { title: t("title") };
}

export default async function EditLoanProductPage({ params }: { params: Promise<{ productId: string }> }) {
  const user = await requireUser();
  const t = await getTranslations("loans");
  if (!canManageLoanProducts(user.roles)) return <p className="notice">{t("productEdit.noAccess")}</p>;
  const { productId } = await params;
  const data = await withTenant(getAppDb(), user.tenantId, async (ctx) => {
    const product = await getLoanProduct(ctx, productId);
    return product ? { product, history: await loanProductEditHistory(ctx, product.id, 20) } : null;
  });
  if (!data) notFound();
  const { product, history } = data;
  const locale = await pageLocale();
  const name = primaryName(product, locale);

  return (
    <div className="loans">
      <Link href="/loans#products" className="crumb">
        ← {t("title")}
      </Link>
      <header className="page-head">
        <div>
          <h1>{t("productEdit.heading", { name })}</h1>
          <p className="muted">{t("productEdit.subtitle")}</p>
        </div>
        {!product.active && <span className="chip">{t("products.off")}</span>}
      </header>
      <LoanProductForm
        edit={{
          productId: product.id,
          code: product.code,
          revision: product.revision,
          original: formValues(product, locale),
          liveLoans: product.liveLoans,
          waiting: product.waiting,
        }}
      />
      <ProductHistory history={history} locale={locale} chargeLabel={product.chargeLabel} />
    </div>
  );
}
