export interface Registered {
  name: string;
  run(): Promise<void>;
}

export interface Context {
  after(work: () => unknown): void;
}

export const registered: Registered[] = [];

export default function test(name: string, run: (context: Context) => unknown): void;
export default function test(name: string, options: object, run: (context: Context) => unknown): void;
export default function test(name: string, options: unknown, run?: (context: Context) => unknown): void {
  const work = typeof options === "function" ? options as (context: Context) => unknown : run;
  if (!work) throw new Error(`The test "${name}" has nothing to run`);
  registered.push({
    name,
    run: async () => {
      const cleanups: (() => unknown)[] = [];
      try { await work({ after: cleanup => { cleanups.push(cleanup); } }); }
      finally { for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(() => {}); }
    },
  });
}

export function after(): void {}
