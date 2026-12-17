import type { ReactNode } from 'react';
import './parked.css';

/**
 * The parked mode's own root layout (release E PARK-TPL-2; root layouts under `/sr/[site]/[v]` and
 * `/pk/[host]`, none at the app root). Ported from vivreal-parking `src/app/layout.tsx` at 53ca803e:
 * no font package, no analytics, no provider tree, no site read.
 */
export default function ParkedLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
