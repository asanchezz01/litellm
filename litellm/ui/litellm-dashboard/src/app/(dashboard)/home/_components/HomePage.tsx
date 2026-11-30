"use client";

import { useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { fetchPtaxQuote, PTAX_SOURCE_URL } from "@/lib/http/ptax";
import { House, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import useAuthorized from "@/app/(dashboard)/hooks/useAuthorized";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { AreaChart } from "@/components/shared/charts";
import { PageHeader, PageHeaderControls, PageHeaderTitle } from "@/components/shared/PageHeader";
import { Panel, Segmented } from "@/app/(dashboard)/usage/_components/components/overview/Primitives";
import { uiHref } from "@/utils/uiHref";
import { useHomeUsage } from "./useHomeUsage";
import ConsumptionRanking from "./ConsumptionRanking";

const PERIODS = ["7", "30", "90"] as const;
const periodParser = parseAsStringLiteral(PERIODS).withDefault("7");

export default function HomePage() {
  const { t, i18n } = useTranslation();
  const { isViewOnly } = useAuthorized();
  const [period, setPeriod] = useQueryState("homeDays", periodParser);
  const [currency, setCurrency] = useState<"USD" | "BRL">("USD");
  const [rate, setRate] = useState("");
  const [rateMode, setRateMode] = useState<"automatic" | "manual">("automatic");
  const quoteOptions = {
    queryKey: ["ptax", "USD-BRL", "closing"],
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchPtaxQuote(new Date(), signal),
    enabled: currency === "BRL" && rateMode === "automatic",
    staleTime: 60 * 60 * 1000,
    refetchInterval: 60 * 60 * 1000,
    retry: 1,
  };
  const quote = useQuery(quoteOptions);
  const exchangeRate = rateMode === "automatic" ? quote.data?.rate ?? 0 : Number(rate.replace(",", "."));
  const validRate = Number.isFinite(exchangeRate) && exchangeRate > 0;
  const usage = useHomeUsage(Number(period));
  const number = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  const money = (value: number) => {
    if (currency === "BRL" && !validRate) return t("home.consumption.rateUnavailable");
    return new Intl.NumberFormat(i18n.language, { style: "currency", currency, maximumFractionDigits: 4 }).format(
      value * (currency === "BRL" ? exchangeRate : 1),
    );
  };
  const daily = [...usage.results]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => ({
      date: day.date,
      input: day.metrics.prompt_tokens,
      output: day.metrics.completion_tokens,
    }));
  const stats = [
    { label: t("home.consumption.totalTokens"), value: number(usage.totals.tokens) },
    { label: t("home.consumption.inputTokens"), value: number(usage.totals.inputTokens) },
    { label: t("home.consumption.outputTokens"), value: number(usage.totals.outputTokens) },
    { label: t("home.consumption.cost"), value: money(usage.totals.spend) },
  ];

  return (
    <>
      <PageHeader>
        <PageHeaderTitle>
          <House />
          {t("home.consumption.title")}
        </PageHeaderTitle>
        {!isViewOnly && (
          <PageHeaderControls>
            <Button render={<a href={uiHref("api-keys?create=true")} />}>
              <Plus />
              {t("home.page.createKey")}
            </Button>
          </PageHeaderControls>
        )}
      </PageHeader>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <Segmented
          label={t("home.consumption.period")}
          value={period}
          options={PERIODS.map((value) => ({ value, label: t("home.consumption.days", { count: Number(value) }) }))}
          onChange={(value) => void setPeriod(value)}
        />
        <div className="flex flex-wrap items-end gap-4">
          <Segmented
            label={t("home.consumption.currency")}
            value={currency}
            options={[
              { value: "USD", label: "USD" },
              { value: "BRL", label: "BRL" },
            ]}
            onChange={setCurrency}
          />
          {currency === "BRL" && (
            <Segmented
              label={t("home.consumption.rateMode")}
              value={rateMode}
              options={[
                { value: "automatic", label: t("home.consumption.automatic") },
                { value: "manual", label: t("home.consumption.manual") },
              ]}
              onChange={setRateMode}
            />
          )}
          {currency === "BRL" && rateMode === "manual" && (
            <label className="flex flex-col gap-1 text-sm">
              {t("home.consumption.exchangeRate")}
              <Input
                className="w-40"
                inputMode="decimal"
                value={rate}
                onChange={(event) => setRate(event.target.value)}
                aria-invalid={!validRate}
                aria-describedby="home-rate-note"
              />
            </label>
          )}
        </div>
      </div>
      {currency === "BRL" && (
        <div id="home-rate-note" className="flex flex-col gap-2 text-sm text-muted-foreground" aria-live="polite">
          {rateMode === "manual" && (
            <p>{t(validRate ? "home.consumption.rateNote" : "home.consumption.rateRequired")}</p>
          )}
          {rateMode === "automatic" && <AutomaticQuote quote={quote} />}
        </div>
      )}
      {usage.failed && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border p-4">
          <span className="text-destructive">{t("home.page.usageFailed")}</span>
          <Button variant="outline" onClick={usage.retry}>
            {t("home.page.retry")}
          </Button>
        </div>
      )}
      {!usage.failed && usage.loading && (
        <div role="status" aria-label={t("home.consumption.loading")}>
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {!usage.failed && !usage.loading && (
        <>
          <dl className="grid grid-cols-2 gap-6 border-y py-6 lg:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label} className="min-w-0">
                <dt className="text-sm text-muted-foreground">{stat.label}</dt>
                <dd className="mt-2 break-words text-2xl font-semibold tabular-nums">{stat.value}</dd>
              </div>
            ))}
          </dl>
          <Panel title={t("home.consumption.daily")} subtitle={t("home.consumption.utc")}>
            <AreaChart
              data={daily}
              index="date"
              categories={["input", "output"]}
              categoryLabels={{ input: t("home.consumption.inputTokens"), output: t("home.consumption.outputTokens") }}
              valueFormatter={number}
            />
          </Panel>
          <div className="grid min-w-0 gap-6 xl:grid-cols-2">
            <ConsumptionRanking results={usage.results} dimension="models" money={money} />
            <ConsumptionRanking results={usage.results} dimension="api_keys" money={money} />
          </div>
          {usage.keysTruncated && (
            <p className="text-sm text-muted-foreground">{t("home.consumption.keysTruncated")}</p>
          )}
        </>
      )}
    </>
  );
}

function AutomaticQuote({ quote }: { quote: UseQueryResult<Awaited<ReturnType<typeof fetchPtaxQuote>>> }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {quote.isPending && <p role="status">{t("home.consumption.quoteLoading")}</p>}
      {quote.data && (
        <p>
          <a href={PTAX_SOURCE_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
            {t("home.consumption.quoteSource")}
          </a>
          {" · "}
          {t("home.consumption.quoteValue", {
            rate: new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 4, maximumFractionDigits: 6 }).format(
              quote.data.rate,
            ),
            date: new Intl.DateTimeFormat(i18n.language, {
              dateStyle: "short",
              timeZone: "America/Sao_Paulo",
            }).format(new Date(quote.data.publishedAt)),
          })}
        </p>
      )}
      {quote.isError && (
        <p role="alert" className="text-destructive">
          {t("home.consumption.quoteFailed")}
        </p>
      )}
      <p>{t("home.consumption.automaticNote")}</p>
      <Button
        className="self-start"
        variant="outline"
        size="sm"
        disabled={quote.isFetching}
        onClick={() => void quote.refetch()}
      >
        {t("home.consumption.refreshQuote")}
      </Button>
    </>
  );
}
