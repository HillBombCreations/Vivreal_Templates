'use client';

import { usePathname } from 'next/navigation';
import { publicPathname } from '@/lib/publicPath';

/**
 * `usePathname()` with the shared server's internal prefixes taken off (Release E (hosting design 6.3)): the path the
 * visitor sees, never `/sr/<site>/<version>`, `/_h/<host>` or `/pk/<host>`. Every component reads
 * the path through here (`src/lib/publicPath.test.ts` pins it).
 */
export function usePublicPathname(): string {
  return publicPathname(usePathname());
}
