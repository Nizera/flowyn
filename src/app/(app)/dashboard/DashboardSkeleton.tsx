import { Skeleton } from '@/components/Skeleton'

// Skeleton de página inteira do Dashboard, espelhando a geometria real:
// botão Sincronizar, barra de presets (grade 3 colunas no celular, linha no
// desktop), card de receita + meta, KPIs e blocos inferiores. Usado no
// carregamento inicial da página; nas trocas de filtro a tela permanece e
// só os números atualizam (sem skeleton).
export function DashboardSkeleton() {
  return (
    <div className="space-y-6 tabular-nums" aria-busy="true" aria-label="Carregando dashboard">
      <div className="flex items-center justify-end">
        <Skeleton className="h-10 w-32 rounded-xl" />
      </div>
      <div className="grid grid-cols-3 gap-1.5 rounded-2xl border border-border bg-card p-1.5 [&>*:last-child]:col-span-3 sm:flex sm:flex-wrap sm:gap-1 sm:rounded-xl sm:p-1 sm:[&>*:last-child]:col-span-1">
        {[...Array(7)].map((_, i) => (
          <Skeleton key={i} className="min-h-11 rounded-xl sm:min-h-9 sm:w-24 sm:rounded-lg" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="min-h-[220px] rounded-2xl border border-border bg-card p-6 lg:col-span-8">
          <Skeleton className="mb-2 h-3 w-32 rounded" />
          <Skeleton className="mb-4 h-10 w-48 rounded" />
          <div className="grid grid-cols-3 gap-4 pt-4">
            {[...Array(3)].map((_, i) => (
              <div key={i}>
                <Skeleton className="mb-1 h-3 w-20 rounded" />
                <Skeleton className="h-6 w-16 rounded" />
              </div>
            ))}
          </div>
        </section>
        <div className="min-h-[220px] rounded-2xl border border-border bg-card p-6 lg:col-span-4">
          <Skeleton className="mb-2 h-3 w-24 rounded" />
          <Skeleton className="mb-4 h-10 w-32 rounded" />
          <Skeleton className="h-3 w-20 rounded" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="h-28 rounded-2xl border border-border bg-card p-4">
            <Skeleton className="mb-2 h-3 w-20 rounded" />
            <Skeleton className="h-7 w-16 rounded" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-4">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="h-64 rounded-2xl border border-border bg-card p-5">
            <Skeleton className="mb-4 h-4 w-32 rounded" />
            <div className="space-y-3">
              {[...Array(5)].map((_, j) => (
                <Skeleton key={j} className="h-8 rounded" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
