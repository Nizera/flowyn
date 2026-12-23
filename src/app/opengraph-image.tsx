import { brandImage } from '@/lib/brand-image';

export const alt = 'Flowyn';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return brandImage(size.width, size.height, 0.53);
}
