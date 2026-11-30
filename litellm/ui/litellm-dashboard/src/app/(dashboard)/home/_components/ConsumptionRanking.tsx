"use client";

import { useTranslation } from "react-i18next";
import type { DailyData } from "@/components/UsagePage/types";
import { BarChart } from "@/components/shared/charts";
import { Panel } from "@/app/(dashboard)/usage/_components/components/overview/Primitives";
import { rollUpBreakdown } from "@/app/(dashboard)/usage/_components/components/overview/overviewData";

export default function ConsumptionRanking({
  results,
  dimension,
  money,
}: {
  results: readonly DailyData[];
  dimension: "models" | "api_keys";
  money: (value: number) => string;
}) {
  const { t, i18n } = useTranslation();
  const number = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  const rows = rollUpBreakdown(results, dimension)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 10);
  const label = (key: string) => {
    if (dimension === "models") return key;
    const alias = results.map((day) => day.breakdown.api_keys[key]?.metadata.key_alias).find(Boolean);
    return alias || `${key.slice(0, 6)}…${key.slice(-4)}`;
  };
  const data = rows.map((row, index) => ({ ...row, label: `${index + 1}. ${label(row.key)}` }));
  return (
    <Panel
      title={t(dimension === "models" ? "home.consumption.byModel" : "home.consumption.byKey")}
      subtitle={t("home.consumption.topTen")}
    >
      <BarChart
        data={data}
        index="label"
        categories={["tokens"]}
        layout="vertical"
        yAxisWidth={140}
        categoryLabels={{ tokens: t("home.consumption.totalTokens") }}
        valueFormatter={number}
        showLegend={false}
      />
      {data.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">{t("home.consumption.topTen")}</caption>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="py-2">
                  {t(dimension === "models" ? "home.consumption.model" : "home.consumption.key")}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t("home.consumption.totalTokens")}
                </th>
                <th scope="col" className="py-2 text-right">
                  {t("home.consumption.cost")}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.key} className="border-b last:border-0">
                  <th scope="row" className="max-w-48 truncate py-3 text-left font-normal" title={label(row.key)}>
                    {row.label}
                  </th>
                  <td className="px-3 py-3 text-right">{number(row.tokens)}</td>
                  <td className="py-3 text-right">{money(row.spend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
