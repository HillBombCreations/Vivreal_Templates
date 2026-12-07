'use client';

import { usePathname } from 'next/navigation';
import { publicPathname } from '@/lib/publicPath';

/**
 * `usePathname()` with the spike's internal prefixes taken off (R-SPIKE-SERVER T5): the path the
 * visitor sees, never `/sr/<site>/<version>`, `/_h/<host>` or `/pk/<host>`. Every component reads
 * the path through here (`src/lib/publicPath.test.ts` pins it).
 */
export function usePublicPathname(): string {
  return publicPathname(usePathname());
}
