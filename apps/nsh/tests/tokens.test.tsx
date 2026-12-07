import { describe, expect, test } from "nsh/test";
import { parseTokens } from "../src/lib/format";

describe("token counts as typed", () => {
  test("plain numbers, with separators", () => {
    expect(parseTokens("20000")).toBe(20_000);
    expect(parseTokens(" 20,000 ")).toBe(20_000);
    expect(parseTokens("20_000")).toBe(20_000);
    expect(parseTokens("0")).toBe(0);
  });

  test("K and M suffixes, any case, with decimals", () => {
    expect(parseTokens("600K")).toBe(600_000);
    expect(parseTokens("600k")).toBe(600_000);
    expect(parseTokens("0.1M")).toBe(100_000);
    expect(parseTokens("1.5m")).toBe(1_500_000);
    expect(parseTokens("64 K")).toBe(64_000);
    expect(parseTokens(".5K")).toBe(500);
    expect(parseTokens("16.384K")).toBe(16_384);
    expect(parseTokens("0.30M")).toBe(300_000);
  });

  test("anything that isn't a whole number of tokens is refused", () => {
    for (const text of ["", "K", ".", "1.5", "1.2345K", "0.0000001M", "-5", "5G", "1e5", "5KM", "abc", "1.2.3K"]) expect(parseTokens(text)).toBe(undefined);
  });
});
