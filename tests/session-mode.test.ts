import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import fastModeExtension from "../extensions/fast-mode.ts";

function agent(flags: string[] = []) {
  const handlers = new Map<string, Function>();
  const commands = new Map<string, { handler: Function }>();
  const context = {
    cwd: process.env.PI_CODING_AGENT_DIR!,
    model: { provider: "openai-codex", id: "gpt-6-astra" },
    hasUI: false,
  };
  fastModeExtension({
    on: (name: string, handler: Function) => handlers.set(name, handler),
    registerFlag: () => {},
    registerCommand: (name: string, command: { handler: Function }) => commands.set(name, command),
    getFlag: (name: string) => flags.includes(name),
  } as any);
  return {
    start: (reason = "startup") => handlers.get("session_start")!({ reason }, context),
    command: (name: string, args: string) => commands.get(name)!.handler(args, context),
    tier: () => handlers.get("before_provider_request")!({ payload: {} }, context)?.service_tier,
  };
}

async function isolatedSettings(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "pi-fast-scope-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  try {
    await run(directory);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

test("new agents ignore legacy global and project fast-mode settings", async () => {
  await isolatedSettings(async (directory) => {
    const settings = JSON.stringify({ "pi-fast": { mode: "fast" } });
    await writeFile(join(directory, "settings.json"), settings);
    await mkdir(join(directory, ".pi"));
    await writeFile(join(directory, ".pi", "settings.json"), settings);
    const current = agent();
    await current.start();
    assert.equal(current.tier(), undefined);
  });
});

test("commands change only their agent and never write settings", async () => {
  await isolatedSettings(async (directory) => {
    const original = JSON.stringify({ "pi-fast": { mode: "off" }, theme: "dark" });
    await writeFile(join(directory, "settings.json"), original);
    const extension = new URL("../extensions/fast-mode.ts", import.meta.url).href;
    // Process exit waits for pending filesystem writes, including the old write queue.
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fastModeExtension from ${JSON.stringify(extension)};
      ${agent.toString()}
      const current = agent();
      const sibling = agent();
      await current.start();
      await sibling.start();
      await current.command('fast', 'on');
      if (current.tier() !== 'priority' || sibling.tier() !== undefined) throw Error('fast scope');
      await current.command('ultrafast', 'on');
      if (current.tier() !== 'ultrafast' || sibling.tier() !== undefined) throw Error('ultrafast scope');
    `], { encoding: "utf8", env: process.env });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await readFile(join(directory, "settings.json"), "utf8"), original);
    const later = agent();
    await later.start();
    assert.equal(later.tier(), undefined);
  });
});

for (const reason of ["new", "resume", "fork", "reload"]) {
  test(`${reason} starts with speed mode off rather than reapplying startup flags`, async () => {
    await isolatedSettings(async () => {
      const current = agent(["fast", "ultra-fast"]);
      await current.start();
      assert.equal(current.tier(), "ultrafast");
      await current.start(reason);
      assert.equal(current.tier(), undefined);
    });
  });
}

test("commands retain toggle, off, status, and mutual-exclusion behavior", async () => {
  await isolatedSettings(async () => {
    const current = agent();
    await current.start();
    await current.command("fast", "");
    assert.equal(current.tier(), "priority");
    await current.command("fast", "status");
    assert.equal(current.tier(), "priority");
    await current.command("ultrafast", "");
    assert.equal(current.tier(), "ultrafast");
    await current.command("ultrafast", "");
    assert.equal(current.tier(), undefined);
    await current.command("fast", "on");
    await current.command("fast", "off");
    assert.equal(current.tier(), undefined);
  });
});
