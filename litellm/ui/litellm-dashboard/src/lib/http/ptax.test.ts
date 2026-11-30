import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPtaxQuote } from "./ptax";

afterEach(() => vi.unstubAllGlobals());

const closing = { cotacaoVenda: 5.25, dataHoraCotacao: "2026-11-27 13:05:01.123456", tipoBoletim: "Fechamento" };

describe("PTAX quotes", () => {
  it("requests the latest closing across non-business days, without sending credentials", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ value: [closing] }));
    vi.stubGlobal("fetch", fetch);
    const quote = await fetchPtaxQuote(new Date("2026-11-30T01:00:00Z"));
    expect(quote).toEqual({ rate: closing.cotacaoVenda, publishedAt: "2026-11-27T13:05:01.123456-03:00" });
    const [input, options] = fetch.mock.lastCall!;
    const url = new URL(input);
    expect(url.searchParams.get("@dataFinalCotacao")).toBe("'11-29-2026'");
    expect(url.searchParams.get("$filter")).toBe("tipoBoletim eq 'Fechamento'");
    expect(url.searchParams.get("$orderby")).toBe("dataHoraCotacao desc");
    expect(url.searchParams.get("$top")).toBe("1");
    expect(input).not.toContain("+");
    expect(options.credentials).toBe("omit");
    expect(options.headers).not.toHaveProperty("Authorization");
  });

  it.each([
    { value: [] },
    { value: [{ ...closing, cotacaoVenda: 0 }] },
    { value: [{ ...closing, cotacaoVenda: -1 }] },
    { value: [{ ...closing, cotacaoVenda: "5.25" }] },
    { value: [{ ...closing, dataHoraCotacao: "invalid" }] },
    { value: [{ ...closing, tipoBoletim: "Abertura" }] },
  ])("rejects an unusable quote %#", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
    await expect(fetchPtaxQuote()).rejects.toThrow();
  });

  it("reports HTTP failures instead of converting with an invalid rate", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Unavailable", { status: 503 })));
    await expect(fetchPtaxQuote()).rejects.toThrow("Unavailable");
  });
});
