import { RunnerError } from "../../protocol.js";

export function fail(status: number, _code: string, message: string): never {
  throw new RunnerError(status, message.replace(/\.$/, ""));
}
