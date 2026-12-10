// Resolve um token de cor de gráfico (ex.: "var(--color-chart-positive)")
// para componentes RGB, para uso em canvas. Aceita também hex direto.
export function resolveChartColor(color: string, el?: Element | null): { r: number; g: number; b: number } {
  let value = color.trim()
  const varMatch = value.match(/^var\((--[\w-]+)\)$/)
  if (varMatch && typeof window !== 'undefined') {
    value = getComputedStyle(el ?? document.documentElement)
      .getPropertyValue(varMatch[1])
      .trim()
  }
  const hex = value.replace('#', '')
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return {
      r: parseInt(hex.substring(0, 2), 16),
      g: parseInt(hex.substring(2, 4), 16),
      b: parseInt(hex.substring(4, 6), 16),
    }
  }
  const rgb = value.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/)
  if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) }
  return { r: 249, g: 115, b: 22 }
}
