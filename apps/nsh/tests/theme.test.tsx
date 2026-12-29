import { describe, expect, test } from "nsh/test";
import { fonts } from "../src/fonts";
import { componentTheme, paletteOf } from "../src/theme";
import { themes, type ColorToken } from "../src/tokens";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255).map(value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(one: string, other: string): number {
  const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (light! + 0.05) / (dark! + 0.05);
}

function over(wash: string, surface: string): string {
  const share = wash.length === 9 ? parseInt(wash.slice(7), 16) / 255 : 1;
  return `#${[1, 3, 5].map(index => Math.round(parseInt(wash.slice(index, index + 2), 16) * share + parseInt(surface.slice(index, index + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
}

const surfaces: readonly ColorToken[] = ["background", "surface-sidebar", "surface1", "surface2", "surface3"];
const read: readonly ColorToken[] = ["foreground", "foreground-muted", "status-success", "status-warning", "status-danger", "status-info", "status-merged"];

describe("the light and dark themes", () => {
  for (const name of ["light", "dark"] as const) {
    const { colors } = themes[name];
    test(`${name}: text reads on every surface`, () => {
      const low = surfaces.flatMap(surface => [
        ...read.filter(text => contrast(colors[text], colors[surface]) < 4.5),
        ...(contrast(colors["foreground-extra-muted"], colors[surface]) < 3 ? ["foreground-extra-muted"] : []),
      ].map(text => `${text} on ${surface}`));
      expect(low).toEqual([]);
    });
    test(`${name}: a status reads on its own tint, whatever that is on`, () => {
      const low = Object.entries(paletteOf(themes[name]).tones).flatMap(([tone, { text, background }]) => surfaces
        .filter(surface => contrast(text, over(background, colors[surface])) < 4.5).map(surface => `${tone} on ${surface}`));
      expect(low).toEqual([]);
    });
    test(`${name}: a button's label reads on it, and a control stands out from the page`, () => {
      expect(contrast(colors["accent-foreground"], colors.accent) >= 4.5).toBe(true);
      expect(contrast(colors["accent-foreground"], colors["accent-hover"]) >= 4.5).toBe(true);
      expect(contrast(colors.background, colors["status-danger"]) >= 4.5).toBe(true);
      expect(contrast(paletteOf(themes[name]).onTurn, colors.turn) >= 4.5).toBe(true);
      expect(colors.surface3 !== colors.background).toBe(true);
    });
  }
});

describe("the theme Native Shell's components take", () => {
  test("has the app's fonts, with the system's for what they lack", () => {
    expect(componentTheme("system").cssVars.theme).toEqual({ "font-sans": fonts.sans, "font-mono": fonts.mono });
    expect(fonts.sans.endsWith(", sans-serif")).toBe(true);
    expect(fonts.mono.endsWith(", monospace")).toBe(true);
  });

  test("follows the theme chosen, Pikibun's night in place of dark", () => {
    expect(componentTheme("system").cssVars.dark!.foreground).toBe(themes.dark.colors.foreground);
    expect(componentTheme("pikibun").cssVars.dark!.foreground).toBe(themes.pikibun.colors.foreground);
    expect(componentTheme("pikibun").cssVars.light!.foreground).toBe(themes.light.colors.foreground);
  });
});
