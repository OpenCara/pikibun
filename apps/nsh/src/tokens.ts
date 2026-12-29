export type ThemeName = "light" | "dark" | "pikibun";

export const colorTokens = [
  "background", "surface-sidebar", "surface1", "surface2", "surface3", "interaction", "interaction-strong", "border", "border-accent",
  "foreground", "foreground-muted", "foreground-extra-muted", "accent", "accent-hover", "accent-foreground",
  "status-success", "status-warning", "status-danger", "status-info", "status-merged",
  "dot-success", "dot-warning", "dot-danger", "dot-running", "code-background", "turn",
] as const;

export type ColorToken = (typeof colorTokens)[number];

export interface ThemeTokens {
  scheme: "light" | "dark";
  colors: Record<ColorToken, string>;
  shadow: string;
}

export const themes: Record<ThemeName, ThemeTokens> = {
  light: {
    scheme: "light",
    colors: {
      "background": "#e3e5ed", "surface-sidebar": "#dadce6", "surface1": "#fbfbfe", "surface2": "#eff0f6", "surface3": "#d8dbe6",
      "interaction": "#1b17300d", "interaction-strong": "#1b17301a", "border": "#d0d3df", "border-accent": "#b3b7c8",
      "foreground": "#1b1730", "foreground-muted": "#575370", "foreground-extra-muted": "#706c88",
      "accent": "#1b1730", "accent-hover": "#38325a", "accent-foreground": "#fbfbfe",
      "status-success": "#11603c", "status-warning": "#754c00", "status-danger": "#9e2618", "status-info": "#065f5c", "status-merged": "#6340b8",
      "dot-success": "#2f9a63", "dot-warning": "#e0a000", "dot-danger": "#d2402c", "dot-running": "#0b8580", "code-background": "#eff0f6", "turn": "#ffc31f",
    },
    shadow: "0 10px 40px rgba(27, 23, 48, 0.16)",
  },
  dark: {
    scheme: "dark",
    colors: {
      "background": "#12101c", "surface-sidebar": "#171424", "surface1": "#1d1a2b", "surface2": "#262338", "surface3": "#322e49",
      "interaction": "#ffffff0f", "interaction-strong": "#ffffff1c", "border": "#2c2940", "border-accent": "#453f62",
      "foreground": "#efedf6", "foreground-muted": "#b1adc6", "foreground-extra-muted": "#8f8ba8",
      "accent": "#efedf6", "accent-hover": "#ffffff", "accent-foreground": "#1b1730",
      "status-success": "#8fdcb4", "status-warning": "#ffc93a", "status-danger": "#ff9a8a", "status-info": "#6fd0ca", "status-merged": "#bda6f7",
      "dot-success": "#4fd98e", "dot-warning": "#ffc93a", "dot-danger": "#ff7d69", "dot-running": "#35b5ae", "code-background": "#1a1728", "turn": "#ffc93a",
    },
    shadow: "0 12px 44px rgba(0, 0, 0, 0.6)",
  },
  pikibun: {
    scheme: "dark",
    colors: {
      "background": "#110530", "surface-sidebar": "#160937", "surface1": "#190c3b", "surface2": "#221447", "surface3": "#2c1c55",
      "interaction": "#bfaaee12", "interaction-strong": "#bfaaee21", "border": "#2b1a52", "border-accent": "#40296e",
      "foreground": "#f7ebd3", "foreground-muted": "#b9abd8", "foreground-extra-muted": "#7d6ca8",
      "accent": "#bfaaee", "accent-hover": "#d3c4f7", "accent-foreground": "#170a36",
      "status-success": "#8bd7a9", "status-warning": "#f3cf7f", "status-danger": "#f2937f", "status-info": "#a0b9f6", "status-merged": "#d7aaff",
      "dot-success": "#4fd98e", "dot-warning": "#f7c75a", "dot-danger": "#ff7a66", "dot-running": "#8fa6ff", "code-background": "#180a38", "turn": "#f7c75a",
    },
    shadow: "0 12px 36px rgba(4, 0, 18, 0.7)",
  },
};
