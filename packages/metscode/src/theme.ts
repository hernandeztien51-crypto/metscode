// Metscode themes: build a full opencode v1 theme from a handful of colors, or from a picture.
// A terminal can't paint an image itself, so "backgrounds" work two ways:
//   1. a "transparent" background, so your terminal's own background image or blur shows through;
//   2. a theme whose colors are pulled from your wallpaper (`metscode theme from-image`).

export interface Palette {
  background: string // "transparent" allowed
  panel?: string
  element?: string
  text: string
  muted?: string
  primary: string
  secondary?: string
  accent?: string
  error?: string
  warning?: string
  success?: string
  info?: string
}

type RGB = [number, number, number]
const hex = (h: string): RGB => {
  const v = h.replace("#", "")
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)) as RGB
}
const toHex = (c: RGB) => "#" + c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("")
const mix = (a: string, b: string, t: number) => {
  if (a === "transparent") return b
  const [x, y] = [hex(a), hex(b)]
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as RGB)
}
const lum = (h: string) => {
  const [r, g, b] = hex(h).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** Full theme document (dark + light) from a palette. */
export function makeTheme(p: Palette) {
  const glass = p.background === "transparent"
  const base = glass ? "#0b0d12" : p.background
  const d = {
    bg: p.background,
    panel: glass ? "transparent" : (p.panel ?? mix(base, p.text, 0.05)),
    element: glass ? "transparent" : (p.element ?? mix(base, p.text, 0.1)),
    text: p.text,
    muted: p.muted ?? mix(base, p.text, 0.55),
    primary: p.primary,
    secondary: p.secondary ?? mix(p.primary, p.text, 0.35),
    accent: p.accent ?? mix(p.primary, "#ffffff", 0.3),
    error: p.error ?? "#ff5c7a",
    warning: p.warning ?? "#ffc857",
    success: p.success ?? "#4ade80",
    info: p.info ?? "#60a5fa",
    border: mix(base, p.text, 0.2),
    borderSubtle: mix(base, p.text, 0.12),
  }
  // Light mode: same hues on a near-white page.
  const page = "#fafafa"
  const ink = "#16181d"
  const l = {
    bg: page,
    panel: "#f0f0f2",
    element: "#e6e6ea",
    text: ink,
    muted: "#5d6170",
    primary: mix(p.primary, "#000000", 0.25),
    secondary: mix(d.secondary, "#000000", 0.3),
    accent: mix(d.accent, "#000000", 0.35),
    error: "#c81e45",
    warning: "#a86500",
    success: "#15803d",
    info: "#1d4ed8",
    border: "#cfd0d6",
    borderSubtle: "#e0e1e6",
  }
  const pair = (k: keyof typeof d) => ({ dark: d[k], light: l[k] })
  const diffBg = (c: string, mode: "dark" | "light") => (mode === "dark" ? mix(base, c, 0.18) : mix(page, c, 0.15))
  const theme: Record<string, { dark: string; light: string }> = {
    primary: pair("primary"),
    secondary: pair("secondary"),
    accent: pair("accent"),
    error: pair("error"),
    warning: pair("warning"),
    success: pair("success"),
    info: pair("info"),
    text: pair("text"),
    textMuted: pair("muted"),
    background: pair("bg"),
    backgroundPanel: pair("panel"),
    backgroundElement: pair("element"),
    border: pair("border"),
    borderActive: pair("primary"),
    borderSubtle: pair("borderSubtle"),
    diffAdded: pair("success"),
    diffRemoved: pair("error"),
    diffContext: pair("muted"),
    diffHunkHeader: pair("info"),
    diffHighlightAdded: pair("success"),
    diffHighlightRemoved: pair("error"),
    diffAddedBg: { dark: glass ? "transparent" : diffBg(d.success, "dark"), light: diffBg(l.success, "light") },
    diffRemovedBg: { dark: glass ? "transparent" : diffBg(d.error, "dark"), light: diffBg(l.error, "light") },
    diffContextBg: pair("panel"),
    diffLineNumber: pair("muted"),
    diffAddedLineNumberBg: { dark: glass ? "transparent" : diffBg(d.success, "dark"), light: diffBg(l.success, "light") },
    diffRemovedLineNumberBg: { dark: glass ? "transparent" : diffBg(d.error, "dark"), light: diffBg(l.error, "light") },
    markdownText: pair("text"),
    markdownHeading: pair("primary"),
    markdownLink: pair("accent"),
    markdownLinkText: pair("secondary"),
    markdownCode: pair("success"),
    markdownBlockQuote: pair("muted"),
    markdownEmph: pair("warning"),
    markdownStrong: pair("secondary"),
    markdownHorizontalRule: pair("border"),
    markdownListItem: pair("primary"),
    markdownListEnumeration: pair("accent"),
    markdownImage: pair("accent"),
    markdownImageText: pair("secondary"),
    markdownCodeBlock: pair("text"),
    syntaxComment: pair("muted"),
    syntaxKeyword: pair("primary"),
    syntaxFunction: pair("accent"),
    syntaxVariable: pair("text"),
    syntaxString: pair("success"),
    syntaxNumber: pair("warning"),
    syntaxType: pair("secondary"),
    syntaxOperator: pair("info"),
    syntaxPunctuation: pair("muted"),
  }
  return { $schema: "https://opencode.ai/theme.json", theme }
}

export const PRESETS: Record<string, Palette> = {
  metscode: { background: "#0e1016", text: "#e7e9f0", primary: "#8f73ff", secondary: "#c084fc", accent: "#22d3ee" },
  "metscode-glass": { background: "transparent", text: "#f1f2f6", primary: "#a78bfa", accent: "#67e8f9" },
  "metscode-neon": { background: "#07070c", text: "#f5f5ff", primary: "#ff2bd6", secondary: "#00f0ff", accent: "#faff00", success: "#39ff88" },
  "metscode-ember": { background: "#140d0b", text: "#f6e9e1", primary: "#ff7a3d", secondary: "#ffb347", accent: "#ff4f6d" },
  "metscode-ocean": { background: "#06141b", text: "#e3f3f8", primary: "#2dd4bf", secondary: "#38bdf8", accent: "#a5f3fc" },
  "metscode-paper": { background: "#1a1814", text: "#ece6d8", primary: "#d4a373", secondary: "#a3b18a", accent: "#e9c46a" },
}

/** Pull a palette out of an image with sharp (dominant colors by bucket count). */
export async function paletteFromImage(file: string, glass = false): Promise<Palette> {
  const sharp = (await import("sharp")).default
  const { data, info } = await sharp(file).resize(64, 64, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const buckets = new Map<string, { n: number; sum: RGB }>()
  for (let i = 0; i < data.length; i += info.channels) {
    const c: RGB = [data[i], data[i + 1], data[i + 2]]
    const key = c.map((v) => v >> 5).join(",")
    const b = buckets.get(key) ?? { n: 0, sum: [0, 0, 0] }
    b.n++
    b.sum = [b.sum[0] + c[0], b.sum[1] + c[1], b.sum[2] + c[2]]
    buckets.set(key, b)
  }
  const colors = [...buckets.values()]
    .sort((a, b) => b.n - a.n)
    .map((b) => toHex(b.sum.map((s) => s / b.n) as RGB))
  const sat = (h: string) => {
    const [r, g, b] = hex(h)
    return Math.max(r, g, b) - Math.min(r, g, b)
  }
  const darkest = [...colors.slice(0, 12)].sort((a, b) => lum(a) - lum(b))[0]
  const background = glass ? "transparent" : mix(darkest, "#000000", lum(darkest) > 0.06 ? 0.6 : 0.2)
  const bg = glass ? "#0b0d12" : background
  const vivid = colors.filter((c) => sat(c) > 60).slice(0, 8)
  const readable = (c: string) => {
    let out = c
    for (let i = 0; i < 6 && contrast(out, bg) < 4.5; i++) out = mix(out, "#ffffff", 0.25)
    return out
  }
  const primary = readable(vivid[0] ?? "#7c5cff")
  const secondary = readable(vivid[1] ?? mix(primary, "#ffffff", 0.3))
  const accent = readable(vivid[2] ?? mix(primary, "#00ffff", 0.4))
  return { background, text: "#eceef4", primary, secondary, accent }
}
