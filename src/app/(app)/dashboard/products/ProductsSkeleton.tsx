import { Skeleton } from '@/components/Skeleton'

// Skeleton da lista de produtos: espelha o painel real (título, botão
// Criar, busca e linhas da tabela) nos dois temas glass navy/laranja, sem
// deslocar o layout quando os produtos chegam e a seção revela.
export function ProductsSkeleton() {
  return (
    <section
      className="overflow-hidden rounded-[10px] bg-card px-4 py-4 shadow-[0_1px_0_rgba(15,23,42,0.04)] sm:px-8 sm:py-8"
      aria-busy="true"
      aria-label="Carregando produtos"
    >
      <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Skeleton className="h-8 w-36 rounded-lg" />
          <Skeleton className="mt-2 h-4 w-64 max-w-full rounded" />
        </div>
        <Skeleton className="h-11 w-full rounded-xl sm:w-32" />
      </div>

      <div className="mt-12">
        <div className="flex flex-col gap-4 pb-4 lg:flex-row lg:items-center lg:justify-between">
          <Skeleton className="h-10 w-full max-w-md rounded-xl" />
          <Skeleton className="h-8 w-52 rounded-full" />
        </div>

        <div className="overflow-hidden rounded-lg border border-border">
          <div className="hidden border-b border-border px-5 py-4 lg:flex lg:gap-6">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-4 flex-1 rounded" />
            ))}
          </div>
          <div className="divide-y divide-border">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="flex items-center gap-3 px-5 py-4">
                <Skeleton className="h-11 w-11 shrink-0 rounded-xl" />
                <div className="min-w-0 flex-1">
                  <Skeleton className="h-4 w-40 max-w-full rounded" />
                  <Skeleton className="mt-1.5 h-3 w-24 rounded" />
                </div>
                <Skeleton className="hidden h-6 w-20 rounded-full sm:block" />
                <Skeleton className="hidden h-4 w-16 rounded md:block" />
                <Skeleton className="hidden h-4 w-20 rounded lg:block" />
                <Skeleton className="h-9 w-20 shrink-0 rounded-lg" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
