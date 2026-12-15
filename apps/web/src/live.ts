/**
 * Keeps a reading page current: the island is advanced by scheduled runs, so
 * the page looks for a new world version every two minutes and, when one has
 * been published, reloads its data in place (keeping the reader's position).
 */
const KEY = 'genesis-scroll';

export function watchWorld(dataUrl: string): void {
  let version: number | null = null;
  const check = async () => {
    if (document.hidden) return;
    try {
      const r = await fetch(`${dataUrl}head.json`, { cache: 'no-cache' });
      if (!r.ok) return;
      const head = (await r.json()) as { version: number };
      if (version !== null && head.version !== version) {
        sessionStorage.setItem(KEY, JSON.stringify({ path: location.pathname, y: window.scrollY }));
        location.reload();
      }
      version = head.version;
    } catch {
      /* offline or mid-deploy: try again next time */
    }
  };
  void check();
  window.setInterval(() => void check(), 120_000);
  document.addEventListener('visibilitychange', () => void check());
}

/** After a refresh caused by new data, put the reader back where they were. */
export function restoreScroll(): void {
  const raw = sessionStorage.getItem(KEY);
  if (!raw) return;
  sessionStorage.removeItem(KEY);
  try {
    const saved = JSON.parse(raw) as { path: string; y: number };
    if (saved.path === location.pathname) requestAnimationFrame(() => window.scrollTo(0, saved.y));
  } catch {
    /* ignore */
  }
}
