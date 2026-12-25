// Names that one browser script defines and another reads. The type checker
// (`npm run typecheck`) sees each file on its own, so it learns them here.

interface Window {
  recoverInvestigation(): Promise<void>;
  loupePath(path: string): string;
  // events.js sets this before any page module runs.
  logEvent(name: string, detail?: Record<string, unknown>): void;
}

// loupe.py pastes linked-run.mjs after oversight.mjs into one script, so
// linked-run.mjs calls these oversight.mjs helpers without importing them.
declare const $: (id: string) => any;
declare function element<K extends keyof HTMLElementTagNameMap>(tag: K, value: string | number): HTMLElementTagNameMap[K];
declare function disclosure(label: string, content: unknown): HTMLDetailsElement;
// loupe.py also pastes stage-diagram.mjs into that script, without its export keywords.
declare function teamColors(stages: {group?: unknown}[], declared: unknown): Map<string, string>;
