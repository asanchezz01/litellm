import { z } from "zod";
import { createApiClient } from "./client";

export const PTAX_SOURCE_URL = "https://dadosabertos.bcb.gov.br/dataset/dolar-americano-usd-todos-os-boletins-diarios";
const client = createApiClient({ getBaseUrl: () => "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata" });
const responseSchema = z.object({
  value: z
    .array(
      z.object({
        cotacaoVenda: z.number().finite().positive(),
        dataHoraCotacao: z
          .string()
          .transform((value) => `${value.replace(" ", "T")}-03:00`)
          .pipe(z.iso.datetime({ offset: true })),
        tipoBoletim: z.literal("Fechamento"),
      }),
    )
    .length(1),
});

const dateOptions: Intl.DateTimeFormatOptions = {
  timeZone: "America/Sao_Paulo",
  month: "2-digit",
  day: "2-digit",
  year: "numeric",
};
const bcbDate = (date: Date) => new Intl.DateTimeFormat("en-US", dateOptions).format(date).replaceAll("/", "-");

export async function fetchPtaxQuote(now = new Date(), signal?: AbortSignal) {
  const start = new Date(now.getTime() - 30 * 86400000);
  const params = {
    "@moeda": "'USD'",
    "@dataInicial": `'${bcbDate(start)}'`,
    "@dataFinalCotacao": `'${bcbDate(now)}'`,
    $filter: "tipoBoletim eq 'Fechamento'",
    $orderby: "dataHoraCotacao desc",
    $top: "1",
    $select: "cotacaoVenda,dataHoraCotacao,tipoBoletim",
    $format: "json",
  };
  const query = new URLSearchParams(params);
  const path = "/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)";
  const timeout = AbortSignal.timeout(10000);
  const raw = await client.get<unknown>(`${path}?${query.toString().replaceAll("+", "%20")}`, {
    credentials: "omit",
    headers: { "Content-Type": "text/plain" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const {
    value: [quote],
  } = responseSchema.parse(raw);
  return { rate: quote.cotacaoVenda, publishedAt: quote.dataHoraCotacao };
}
