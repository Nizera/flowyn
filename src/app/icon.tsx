import { brandImage } from '@/lib/brand-image';

export const size = { width: 512, height: 512 };
export const contentType = 'image/png';

export default function Icon() {
  return brandImage(size.width, size.height, 0.78);
}
