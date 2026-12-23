import { brandImage } from '@/lib/brand-image';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

export default function AppleIcon() {
  return brandImage(size.width, size.height, 0.78);
}
