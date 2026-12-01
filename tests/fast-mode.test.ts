import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import fastModeExtension from "../extensions/fast-mode.ts";

async function requestFor(provider: string, id: string, mode = "fast") {
  const handlers = new Map<string, Function>();
  const directory = await mkdtemp(join(tmpdir(), "pi-fast-test-"));
  const previousDirectory = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  let status: string | undefined;
  const context = {
    cwd: directory,
    model: { provider, id },
    hasUI: true,
    ui: {
      setStatus: (_key: string, value: string) => { status = value; },
      theme: { fg: (_color: string, value: string) => value },
      notify: () => {},
    },
  };
  try {
    fastModeExtension({
      on: (event: string, handler: Function) => handlers.set(event, handler),
      registerFlag: () => {},
      registerCommand: () => {},
      getFlag: (name: string) => name === (mode === "ultrafast" ? "ultra-fast" : mode),
    } as any);
    await handlers.get("session_start")!({ reason: "startup" }, context);
    const headers = { "anthropic-beta": "oauth-2025-04-20,claude-code-20250219" };
    handlers.get("before_provider_headers")?.({ headers }, context);
    const payload = { model: id, messages: [], betas: ["oauth-2025-04-20", "claude-code-20250219"] };
    const result = handlers.get("before_provider_request")!({ payload }, context) ?? payload;
    return { headers, payload: result, status };
  } finally {
    if (previousDirectory === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  }
}

for (const provider of ["openai-codex", "openai"]) {
  for (const id of ["gpt-6.2-sol", "gpt-6-astra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4-mini"]) {
    test(`${provider}/${id} requests fast processing`, async () => {
      const result = await requestFor(provider, id);
      assert.equal(result.payload.service_tier, "priority");
      assert.equal(result.status, "Fast");
      assert.equal(result.payload.model, id);
    });
  }

  test(`${provider}/gpt-6.2-sol requests ultra-fast processing`, async () => {
    const result = await requestFor(provider, "gpt-6.2-sol", "ultrafast");
    assert.equal(result.payload.service_tier, "ultrafast");
    assert.equal(result.status, "Ultra-fast");
    assert.equal(result.payload.model, "gpt-6.2-sol");
  });
}

for (const id of ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"]) {
  test(`${id} sends fast speed and preserves existing beta headers`, async () => {
    const result = await requestFor("anthropic", id);
    assert.equal(result.payload.speed, "fast");
    assert.equal(result.status, "Fast");
    assert.deepEqual(result.payload.betas,
      ["oauth-2025-04-20", "claude-code-20250219", "fast-mode-2026-02-01"]);
    assert.equal(result.headers["anthropic-beta"], "oauth-2025-04-20,claude-code-20250219");
  });
}

for (const [provider, id, mode] of [
  ["openai-codex", "gpt-5.3-codex-spark", "fast"],
  ["anthropic", "claude-sonnet-4-6", "fast"],
  ["anthropic", "claude-opus-5-5", "ultrafast"],
  ["other", "gpt-6-astra", "fast"],
  ["openai-codex", "gpt-6-astra", "off"],
]) {
  test(`${provider}/${id} leaves requests unchanged in ${mode} mode`, async () => {
    const result = await requestFor(provider, id, mode);
    assert.deepEqual(result.payload, { model: id, messages: [], betas: ["oauth-2025-04-20", "claude-code-20250219"] });
    assert.equal(result.headers["anthropic-beta"], "oauth-2025-04-20,claude-code-20250219");
    assert.equal(result.status, mode === "off" ? undefined : `${mode === "ultrafast" ? "Ultra-fast" : "Fast"} (inactive)`);
  });
}
