import { ImageResponse } from 'next/og';
import { BRAND_SYMBOL_DATA_URI } from './brand-symbol';

// Azul-noite exato (amostrado da arte oficial) da arte oficial do ícone.
export const BRAND_NAVY = '#010c23';

/**
 * Gera a imagem da marca com fundo azul-noite preenchendo 100% do quadro
 * e o símbolo F real centralizado com margens simétricas.
 * symbolWidthRatio: largura do símbolo em relação à largura do quadro.
 */
export function brandImage(width: number, height: number, symbolWidthRatio: number) {
  const symbolWidth = Math.round(width * symbolWidthRatio);
  // Proporção original do símbolo extraído: 752x556.
  const symbolHeight = Math.round((symbolWidth * 556) / 752);
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: BRAND_NAVY,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={BRAND_SYMBOL_DATA_URI} width={symbolWidth} height={symbolHeight} alt="" />
      </div>
    ),
    { width, height },
  );
}
