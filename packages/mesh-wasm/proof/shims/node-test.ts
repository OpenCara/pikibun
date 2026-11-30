export interface Registered {
  name: string;
  run(): unknown;
}

export const registered: Registered[] = [];

export default function test(name: string, options: unknown, run?: () => unknown): void {
  const work = typeof options === "function" ? options as () => unknown : run;
  if (!work) throw new Error(`The test "${name}" has nothing to run`);
  registered.push({ name, run: work });
}

export function after(): void {}
