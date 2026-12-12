export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export type Api = <T>(path: string, options?: RequestOptions) => Promise<T>;

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Something went wrong. Please try again.";
}

export const segment = (value: string) => encodeURIComponent(value);

export const waits = (error: unknown): boolean => error instanceof ApiError && (error.code === "waits" || error.code === "gone");
