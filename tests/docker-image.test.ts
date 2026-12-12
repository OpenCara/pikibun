import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadConfig } from "../apps/server/src/config.js";
import { app } from "../apps/server/src/index.js";

const repository = new URL("../", import.meta.url);

function imageEnvironment(): Record<string, string> {
  const instructions = readFileSync(new URL("Dockerfile", repository), "utf8").replace(/\\\r?\n/g, " ").split(/\r?\n/)
    .map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  const environment: Record<string, string> = {};
  for (const instruction of instructions.slice(instructions.findLastIndex(line => /^FROM\s/i.test(line)))) {
    const settings = /^ENV\s+(.+)$/i.exec(instruction)?.[1];
    for (const pair of settings?.split(/\s+/) ?? []) {
      const setting = /^([A-Za-z_][A-Za-z0-9_]*)=(\S*)$/.exec(pair);
      assert.ok(setting, `the Dockerfile's ENV sets NAME=value pairs, not ${pair}`);
      environment[setting[1]!] = setting[2]!;
    }
  }
  return environment;
}

function envFileEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const line of readFileSync(new URL("apps/server/.env.example", repository), "utf8").split(/\r?\n/)) {
    const setting = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (setting) environment[setting[1]!] = setting[2]!;
  }
  return environment;
}

test("an .env copied from .env.example keeps each setting the Docker image makes, since compose's env_file overrides it", () => {
  const image = imageEnvironment();
  const envFile = envFileEnvironment();
  for (const name of ["PASSWORD_AUTH", "SIGNUP"]) assert.ok(name in image, `the image sets ${name}`);
  for (const [name, value] of Object.entries(image)) {
    if (name in envFile) assert.equal(envFile[name], value, `.env.example sets ${name}, replacing the image's ${name}=${value}`);
  }
});

test("the Docker image signs people in with a password, and takes no new account, GitHub's neither, until its operator opens sign-up", async () => {
  const config = await loadConfig({ ...imageEnvironment(), ...envFileEnvironment(), DATABASE_URL: "sqlite::memory:" });
  try {
    const health = await (await app.request("/api/health", {}, config.env)).json() as Record<string, unknown>;
    assert.equal(health.passwordAuth, true);
    assert.equal(health.githubSignup, "off");
    assert.equal(health.passwordSignup, "off");
    assert.equal(health.meshConsole, false, "and is no device of anyone's until its operator turns the mesh console on");
    assert.equal(config.mesh, undefined);
    assert.equal(health.pushGateway, false, "nor a push gateway until its operator gives it APNs or FCM credentials");
    assert.equal(config.push, undefined);
    assert.deepEqual(Object.keys(health).sort(), ["backups", "codeSignIn", "databaseConfigured", "databaseProvider", "githubConfigured", "githubSignup", "meshConsole", "ok", "passwordAuth", "passwordSignup", "pushGateway", "testMode", "version", "webApp"],
      "what is left of the Pikibun server signs people in, and says nothing of hosts, sessions or storage");
  } finally {
    await config.env.DB.close();
  }
});
