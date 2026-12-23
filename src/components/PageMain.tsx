import type { ReactNode } from "react";

/**
 * The page's one main area: everything between the header and the footer. Each page draws it, not the
 * shared layout, because each page draws its own header and footer. The site engine draws none (from
 * 1.111.0). `tabIndex` lets "Skip to content" put the focus here.
 */
export default function PageMain({ children }: { children: ReactNode }) {
  return (
    <main id="main-content" tabIndex={-1}>
      {children}
    </main>
  );
}
