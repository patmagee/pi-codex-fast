import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import fastModeExtension from "../extensions/fast-mode.ts";

test("Codex speed tiers preserve model and provider boundaries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-fast-test-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const supportedIds = [
    "gpt-6-sol", "gpt-6.1-sol", "gpt-7.1-sol",
    "gpt-6-astra", "gpt-6.1-astra", "gpt-6.2-astra", "gpt-8-astra",
    "gpt-5.4", "gpt-5.5", "gpt-5.6-sol",
  ];
  const unsupportedIds = [
    "gpt-6.1-sol-spark", "gpt-5.6-sol-spark", "gpt-6.1-sol-extra",
    "gpt-6.1-astral", "gpt-preview-astra", "gpt-6.1-luna", "gpt-5.3",
  ];
  try {
    for (const mode of ["fast", "ultrafast", "off"]) {
      const handlers = new Map();
      fastModeExtension({
        registerFlag() {},
        registerCommand() {},
        getFlag: (name) => name === (mode === "ultrafast" ? "ultra-fast" : mode),
        on: (name, handler) => handlers.set(name, handler),
      });
      const ctx = { cwd: dir, hasUI: false };
      await handlers.get("session_start")({ reason: "startup" }, ctx);
      for (const provider of ["openai-codex", "openai", "anthropic"]) {
        for (const id of [...supportedIds, ...unsupportedIds]) {
          ctx.model = { provider, id };
          const payload = { model: id, input: "hello" };
          const result = handlers.get("before_provider_request")({ payload }, ctx);
          const supported = provider !== "anthropic" && supportedIds.includes(id);
          assert.deepEqual(result, supported && mode !== "off"
            ? { ...payload, service_tier: mode === "fast" ? "priority" : "ultrafast" }
            : undefined, `${provider}/${id} ${mode}`);
          assert.deepEqual(payload, { model: id, input: "hello" });
        }
      }
    }
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
