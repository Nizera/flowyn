// Bloco de skeleton do app logado: vidro dos dois temas (navy/laranja no
// escuro, glass claro no claro) com brilho laranja varrendo. O visual vive
// em globals.css (.flowyn-skeleton, escopado em .flowyn-glass) e respeita
// prefers-reduced-motion. Quem usa define tamanho/formato via className,
// espelhando a geometria do conteúdo real para não deslocar o layout.
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`flowyn-skeleton ${className}`} />
}
