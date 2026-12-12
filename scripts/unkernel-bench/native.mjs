import { execSync } from "node:child_process";
import { writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "native-bench-"));
const env = { ...process.env, npm_config_cache: join(dir, "npm-cache") };
const results = {};
function step(name, cmd) {
  const s = performance.now();
  let code = 0;
  try { execSync(cmd, { shell: "/bin/sh", cwd: dir, env, stdio: ["ignore", "ignore", "pipe"] }); } catch (e) { code = e.status ?? 1; }
  const secs = +((performance.now() - s) / 1000).toFixed(2);
  results[name] = code ? `${secs} (exit ${code})` : secs;
  console.log(`[native] ${String(secs).padStart(8)}s  ${name}${code ? ` EXIT ${code}` : ""}`);
}
step("fork 500 subshells", "i=0; while [ $i -lt 500 ]; do ( : ); i=$((i+1)); done");
step("exec /bin/true x200", "i=0; while [ $i -lt 200 ]; do /bin/true; i=$((i+1)); done");
step("shell loop 300k", "i=0; while [ $i -lt 300000 ]; do i=$((i+1)); done");
step("seq 300k | sort -rn", "seq 300000 | sort -rn > sorted");
step("gzip+gunzip sorted", "gzip -c sorted | gunzip -c > /dev/null");
step("sha256 64 MiB", "head -c 67108864 /dev/zero | sha256sum");
step("4x sha256 64 MiB in parallel", "for i in 1 2 3 4; do (head -c 67108864 /dev/zero | sha256sum >/dev/null) & done; wait");
step("python3 -c pass", "python3 -c pass");
step("python3 sum(range(10M))", "python3 -c 'print(sum(range(10_000_000)))'");
step("node -e 0", "node -e 0");
step("node loop 100M", "node -e 'let s=0; for (let i=0;i<1e8;i++) s+=i; console.log(s)'");
step("npm --version", "npm --version");
step("git clone sindresorhus/is", "git clone -q --depth 1 https://github.com/sindresorhus/is.git is");
step("git clone expressjs/express", "git clone -q --depth 1 https://github.com/expressjs/express.git ex");
step("git status (express)", "cd ex && git status --short | wc -l");
step("npm install cold (is, 531 pkgs)", "cd is && npm install --no-audit --no-fund --ignore-scripts --loglevel=error");
step("npm install warm cache", "cd is && rm -rf node_modules && npm install --no-audit --no-fund --ignore-scripts --loglevel=error");
step("npm install --offline", "cd is && rm -rf node_modules && npm install --offline --no-audit --no-fund --ignore-scripts --loglevel=error");
step("npx tsc --version", "cd is && npx tsc --version");
step("tsc --noEmit (is)", "cd is && ./node_modules/.bin/tsc --noEmit -p .");
writeFileSync(new URL("./results/native.json", import.meta.url), JSON.stringify(results, null, 2));
rmSync(dir, { recursive: true, force: true });
