/**
 * A minimal browser-environment harness for `node --test`.
 *
 * WHY THIS EXISTS. Vivreal_Templates runs its unit suite as
 * `node --experimental-strip-types --test "src/(glob)/*.test.ts"`. Node's type
 * stripping does not transform JSX, so `.tsx` files cannot be imported by a
 * test at all, and the repo carries neither jsdom nor Playwright. The
 * instrumentation cluster (attribution, consent, vendor tags) is nevertheless
 * DOM behaviour, so every DOM-touching module in it is written React-free and
 * exercised here against a hand-built `window` / `document` / `localStorage`.
 *
 * It implements only what those modules touch, and it implements it FAITHFULLY
 * rather than permissively — in particular the cookie jar parses `Max-Age=0`
 * as a delete, because several tests assert that nothing was written.
 *
 * This is not a substitute for a browser. The browser-level proof of the same
 * behaviour is GATE 3 items 15-17 (fresh session / restore / withdrawal), run
 * on the deployed staging host through CloudFront.
 *
 * TWO ORIGINS OVER ONE JAR (DS-CONSENT, release E): with `cookieScopes: true`,
 * `visit(hostname)` loads a new document on another host in the same browser.
 * The cookie jar is shared (a `Domain=.vivreal.io` cookie is seen on every
 * vivreal.io host, a host-only cookie only on the host that set it), and
 * `localStorage` is kept per origin, as a browser keeps it.
 */

export interface FakeElement {
  tagName: string;
  id: string;
  type: string;
  async: boolean;
  src: string;
  innerHTML: string;
  textContent: string;
  parentNode: FakeNode | null;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}

export interface FakeNode {
  childNodes: FakeElement[];
  appendChild(el: FakeElement): FakeElement;
  insertBefore(el: FakeElement, ref: FakeElement | null): FakeElement;
}

/** One cookie as a browser holds it when `installDom({ cookieScopes: true })`. */
export interface ScopedCookie {
  name: string;
  /** The `Domain` it was set with, lowercased without its leading dot; null for a host-only cookie. */
  domain: string | null;
  value: string;
  /** The exact string the page assigned to `document.cookie` to set it. */
  raw: string;
  /** The host the page was on when it set it: a host-only cookie is seen there only. */
  host: string;
}

export interface DomHarness {
  /** Every element appended anywhere in the document, in insertion order. */
  scripts(): FakeElement[];
  /** Decoded `document.cookie` value for `name`, or null. */
  cookie(name: string): string | null;
  /** Every string assigned to `document.cookie`, in order, deletes included. */
  cookieWrites(): string[];
  /**
   * The cookies named `name` the browser holds, one per scope (host-only and
   * each domain). Only with `cookieScopes: true`; empty otherwise.
   */
  cookieScopes(name: string): ScopedCookie[];
  setUrl(pathAndQuery: string): void;
  setHostname(hostname: string): void;
  /**
   * A new document load on `hostname` in the same browser: the jar carries
   * over, `localStorage` is this origin's own (kept per origin), and the
   * session, the injected scripts and the recorded gtag calls start empty.
   */
  visit(hostname: string, pathAndQuery?: string): void;
  setProtocol(protocol: string): void;
  setReferrer(value: string): void;
  setGpc(value: boolean | undefined): void;
  storage: Map<string, string>;
  /** The backing map of the fake `sessionStorage` (per tab; cleared by a fresh install). */
  session: Map<string, string>;
  /** Every `gtag(...)` call recorded in order. */
  gtagCalls(): unknown[][];
  reloads(): number;
  restore(): void;
}

type Globals = typeof globalThis & {
  window?: unknown;
  document?: unknown;
  navigator?: unknown;
  localStorage?: unknown;
  sessionStorage?: unknown;
};

function makeElement(tagName: string): FakeElement {
  const attrs = new Map<string, string>();
  return {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    async: false,
    src: '',
    innerHTML: '',
    textContent: '',
    parentNode: null,
    setAttribute(name: string, value: string) {
      attrs.set(name, String(value));
    },
    getAttribute(name: string) {
      return attrs.has(name) ? (attrs.get(name) as string) : null;
    },
  };
}

/**
 * Install a fake DOM on `globalThis`. Call `restore()` in an `after` hook.
 *
 * @param opts.hostname the page host — the input every apex gate reads.
 */
export function installDom(opts?: {
  hostname?: string;
  protocol?: string;
  path?: string;
  /**
   * Hold cookies per scope, as a browser does: a host-only cookie and a
   * `Domain=` cookie of the same name are two cookies, a delete removes only
   * the scope it names, and a `Domain` the page's host is not inside is
   * refused. Off by default, so every existing test keeps the one-jar
   * behaviour it was written against.
   */
  cookieScopes?: boolean;
}): DomHarness {
  const g = globalThis as Globals;
  // `globalThis.navigator` is an accessor (getter-only) on Node 22, so a plain
  // assignment throws. Save the real descriptors and swap them out properly.
  const GLOBAL_KEYS = ['window', 'document', 'navigator', 'localStorage', 'sessionStorage'] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>(
    GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });

  const jar = new Map<string, string>();
  const scoped = new Map<string, ScopedCookie>();
  const writes: string[] = [];
  const appended: FakeElement[] = [];
  const storage = new Map<string, string>();
  const session = new Map<string, string>();
  /** Each origin's `localStorage`, kept while another origin's document is loaded (`visit`). */
  const originStores = new Map<string, Map<string, string>>();
  const gtagCalls: unknown[][] = [];
  let reloadCount = 0;
  let referrer = '';
  let gpc: boolean | undefined;

  const location = {
    hostname: opts?.hostname ?? 'vivreal.io',
    protocol: opts?.protocol ?? 'https:',
    pathname: '/',
    search: '',
    reload() {
      reloadCount += 1;
    },
  };

  function applyUrl(pathAndQuery: string) {
    const q = pathAndQuery.indexOf('?');
    location.pathname = q === -1 ? pathAndQuery : pathAndQuery.slice(0, q);
    location.search = q === -1 ? '' : pathAndQuery.slice(q);
  }

  if (opts?.path) applyUrl(opts.path);

  function makeContainer(): FakeNode {
    const node: FakeNode = {
      childNodes: [],
      appendChild(el) {
        el.parentNode = node;
        node.childNodes.push(el);
        appended.push(el);
        return el;
      },
      insertBefore(el, ref) {
        el.parentNode = node;
        const idx = ref ? node.childNodes.indexOf(ref) : -1;
        if (idx === -1) node.childNodes.push(el);
        else node.childNodes.splice(idx, 0, el);
        appended.push(el);
        return el;
      },
    };
    return node;
  }

  const head = makeContainer();
  const body = makeContainer();
  // The Clarity snippet inserts itself before the document's first <script>,
  // so the harness always has one for `getElementsByTagName('script')[0]`.
  const anchorScript = makeElement('script');
  body.appendChild(anchorScript);
  appended.length = 0; // the anchor is scaffolding, not a tag under test

  /** The scoped jar's setter: a browser's domain-match and per-scope delete, nothing more. */
  function setScoped(raw: string, name: string, value: string, attrs: string[], expired: boolean) {
    const domainAttr = attrs.map((a) => /^Domain=(.+)$/i.exec(a)).find(Boolean);
    const domain = domainAttr ? domainAttr[1].trim().toLowerCase().replace(/^\./, '') : null;
    const host = location.hostname.toLowerCase();
    if (domain !== null && host !== domain && !host.endsWith(`.${domain}`)) return; // refused, as a browser does
    // A host-only cookie is its host's own: the same name on another host is another cookie.
    const key = `${name}\n${domain ?? `@${host}`}`;
    if (expired) {
      scoped.delete(key);
      return;
    }
    scoped.set(key, { name, domain, value, raw, host });
  }

  /** The cookies this page's host sees: every domain it is inside, and its own host-only ones. */
  function visibleScoped(): ScopedCookie[] {
    const host = location.hostname.toLowerCase();
    return Array.from(scoped.values()).filter((c) =>
      c.domain === null ? c.host === host : host === c.domain || host.endsWith(`.${c.domain}`),
    );
  }

  const document = {
    get cookie(): string {
      if (opts?.cookieScopes) {
        return visibleScoped()
          .map((c) => `${c.name}=${c.value}`)
          .join('; ');
      }
      return Array.from(jar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    set cookie(raw: string) {
      writes.push(raw);
      const parts = raw.split(';').map((s) => s.trim());
      const pair = parts[0] ?? '';
      const attrs = parts.slice(1);
      const eq = pair.indexOf('=');
      if (eq === -1) return;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const maxAge = attrs.map((a) => /^Max-Age=(-?\d+)$/i.exec(a)).find(Boolean);
      if (opts?.cookieScopes) {
        setScoped(raw, name, value, attrs, Boolean(maxAge && Number(maxAge[1]) <= 0));
        return;
      }
      if (maxAge && Number(maxAge[1]) <= 0) {
        jar.delete(name);
        return;
      }
      jar.set(name, value);
    },
    get referrer(): string {
      return referrer;
    },
    head,
    body,
    documentElement: {
      style: { setProperty() {} },
      setAttribute() {},
      removeAttribute() {},
    },
    createElement: (tag: string) => makeElement(tag),
    getElementById: (id: string) => appended.find((el) => el.id === id) ?? null,
    getElementsByTagName: (tag: string) =>
      [anchorScript, ...appended].filter((el) => el.tagName === tag.toUpperCase()),
    querySelector: (sel: string) => {
      const m = /^#(.+)$/.exec(sel);
      return m ? (appended.find((el) => el.id === m[1]) ?? null) : null;
    },
  };

  const localStorage = {
    getItem: (k: string) => (storage.has(k) ? (storage.get(k) as string) : null),
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear(),
  };

  const sessionStorage = {
    getItem: (k: string) => (session.has(k) ? (session.get(k) as string) : null),
    setItem: (k: string, v: string) => void session.set(k, String(v)),
    removeItem: (k: string) => void session.delete(k),
    clear: () => session.clear(),
  };

  const navigator = {
    get globalPrivacyControl() {
      return gpc;
    },
    sendBeacon: () => true,
  };

  const windowObj = {
    location,
    localStorage,
    sessionStorage,
    navigator,
    document,
    gtag: (...args: unknown[]) => void gtagCalls.push(args),
    dataLayer: [] as unknown[],
  };

  define('window', windowObj);
  define('document', document);
  define('navigator', navigator);
  define('localStorage', localStorage);
  define('sessionStorage', sessionStorage);

  return {
    scripts: () => appended.slice(),
    cookie: (name: string) => {
      const raw = opts?.cookieScopes
        ? visibleScoped().find((c) => c.name === name)?.value
        : jar.get(name);
      return raw === undefined ? null : decodeURIComponent(raw);
    },
    cookieWrites: () => writes.slice(),
    cookieScopes: (name: string) => Array.from(scoped.values()).filter((c) => c.name === name),
    setUrl: applyUrl,
    setHostname: (hostname: string) => {
      location.hostname = hostname;
    },
    visit(hostname: string, pathAndQuery = '/') {
      originStores.set(`${location.protocol}//${location.hostname}`, new Map(storage));
      location.hostname = hostname;
      applyUrl(pathAndQuery);
      storage.clear();
      for (const [k, v] of originStores.get(`${location.protocol}//${hostname}`) ?? []) storage.set(k, v);
      session.clear();
      appended.length = 0;
      head.childNodes.length = 0;
      body.childNodes.splice(0, body.childNodes.length, anchorScript);
      gtagCalls.length = 0;
      windowObj.dataLayer.length = 0;
      reloadCount = 0;
    },
    setProtocol: (protocol: string) => {
      location.protocol = protocol;
    },
    setReferrer: (value: string) => {
      referrer = value;
    },
    setGpc: (value: boolean | undefined) => {
      gpc = value;
    },
    storage,
    session,
    gtagCalls: () => gtagCalls.slice(),
    reloads: () => reloadCount,
    restore() {
      for (const key of GLOBAL_KEYS) {
        const descriptor = saved.get(key);
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete g[key];
      }
    },
  };
}
