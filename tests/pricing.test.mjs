import assert from "node:assert/strict";
import test from "node:test";
import fastModeExtension from "../extensions/fast-mode.ts";

function agent(model = "gpt-6.1-sol", mode = "fast", provider = "openai-codex") {
  const handlers = new Map();
  const commands = new Map();
  const ctx = { model: { id: model, provider }, hasUI: false };
  fastModeExtension({
    registerFlag() {},
    registerCommand: (name, command) => commands.set(name, command),
    getFlag: (name) => name === (mode === "ultrafast" ? "ultra-fast" : mode),
    on: (name, handler) => handlers.set(name, handler),
  });
  const emit = (name, event = {}) => handlers.get(name)?.(event, ctx);
  emit("session_start", { reason: "startup" });
  const request = (payload = { model }, startsMessage = true) => {
    const result = emit("before_provider_request", { payload });
    if (startsMessage) emit("message_start", { message: message(model, 1000, provider) });
    return result;
  };
  const report = (tier, id = "response-1", type = "response.completed", overrides = {}) => emit("provider_stream_event", {
    provider, model, api: "openai-codex-responses",
    data: { type, response: { id, service_tier: tier } }, ...overrides,
  });
  return { ctx, emit, request, report, command: (name, arg) => commands.get(name).handler(arg, ctx) };
}

function message(model = "gpt-6.1-sol", prompt = 1000, provider = "openai-codex") {
  return {
    role: "assistant", provider, model, api: "openai-codex-responses",
    responseId: "response-1", content: [], stopReason: "stop", timestamp: 1,
    usage: {
      input: prompt - 300, cacheRead: 200, cacheWrite: 100, output: 500,
      reasoning: 100, totalTokens: prompt + 500,
      cost: { input: 9, cacheRead: 8, cacheWrite: 7, output: 6, total: 30 },
    },
  };
}

const rates = [
  ["gpt-6-astra", "fast", [20, 2, 25, 100], [40, 4, 50, 150]],
  ["gpt-6.1-sol", "fast", [4, 0.2, 5, 20], [8, 0.4, 10, 30]],
  ["gpt-6-luna", "fast", [0.2, 0.02, 0.25, 1], [0.4, 0.04, 0.5, 1.5]],
  ["gpt-6-astra", "ultrafast", [60, 6, 75, 300], [120, 12, 150, 450]],
];

for (const provider of ["openai-codex", "openai"]) {
  for (const [model, mode, short, long] of rates) {
    for (const prompt of [272000, 272001]) {
      test(`${provider}/${model} ${mode} at ${prompt} prompt tokens`, () => {
        const app = agent(model, mode, provider);
        assert.equal(app.request().service_tier, mode === "fast" ? "priority" : "ultrafast");
        const original = message(model, prompt, provider);
        const before = structuredClone(original);
        const result = app.emit("message_end", { message: original })?.message;
        assert.ok(result, "cost replacement returned");
        const [input, cacheRead, cacheWrite, output] = prompt > 272000 ? long : short;
        const cost = {
          input: original.usage.input * input / 1e6,
          cacheRead: 200 * cacheRead / 1e6,
          cacheWrite: 100 * cacheWrite / 1e6,
          output: 500 * output / 1e6,
        };
        cost.total = cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
        assert.deepEqual(result, { ...before, usage: { ...before.usage, cost } });
        assert.deepEqual(original, before, "source message is not mutated");
      });
    }
  }
}

test("mode and selected model changes do not reprice an in-flight response", async () => {
  const app = agent();
  app.request();
  await app.command("fast", "off");
  app.ctx.model = { provider: "anthropic", id: "claude-opus-5-5" };
  assert.equal(app.emit("message_end", { message: message() }).message.usage.cost.input, 700 * 4 / 1e6);
});

for (const tier of ["priority", "ultrafast", "default", "flex", "unknown"]) {
  test(`reported ${tier} overrides requested ultrafast`, () => {
    const app = agent("gpt-6-astra", "ultrafast");
    app.request();
    app.report(tier);
    const result = app.emit("message_end", { message: message("gpt-6-astra") });
    if (tier === "priority" || tier === "ultrafast") {
      assert.equal(result.message.usage.cost.input, 700 * (tier === "priority" ? 20 : 60) / 1e6);
    } else assert.equal(result, undefined);
  });
}

for (const [model, mode, provider] of [
  ["gpt-6.1-sol", "ultrafast", "openai-codex"],
  ["gpt-7.1-sol", "fast", "openai-codex"],
  ["gpt-6.2-astra", "ultrafast", "openai-codex"],
  ["gpt-6-luna", "ultrafast", "openai-codex"],
  ["gpt-5.5", "fast", "openai-codex"],
  ["gpt-6.1-sol", "off", "openai-codex"],
  ["gpt-6.1-sol", "fast", "other"],
  ["claude-opus-5-5", "fast", "anthropic"],
]) {
  test(`unknown or inactive price remains unchanged: ${provider}/${model} ${mode}`, () => {
    const app = agent(model, mode, provider);
    const payload = app.request();
    if (model === "gpt-6-luna") assert.equal(payload, undefined);
    assert.equal(app.emit("message_end", { message: message(model, 1000, provider) }), undefined);
  });
}

for (const boundary of ["turn_start", "agent_end", "session_start"]) {
  test(`${boundary} clears pending pricing`, () => {
    const app = agent();
    app.request();
    app.emit(boundary, { reason: "reload" });
    assert.equal(app.emit("message_end", { message: message() }), undefined);
  });
}

test("unmatched and non-assistant messages do not consume pending pricing", () => {
  const app = agent();
  app.request();
  app.report("priority");
  for (const msg of [{ role: "user" }, message("gpt-6-astra"), { ...message(), responseId: "other" }]) {
    assert.equal(app.emit("message_end", { message: msg }), undefined);
  }
  assert.ok(app.emit("message_end", { message: message() }));
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("unrelated provider events do not change pricing", () => {
  const app = agent();
  app.request();
  app.report("default", "other", "response.completed", { model: "gpt-6-astra" });
  app.report("default", "other", "response.completed", { provider: "other" });
  assert.ok(app.emit("message_end", { message: message() }));
});

test("a new inactive request clears the previous estimate", async () => {
  const app = agent();
  app.request();
  await app.command("fast", "off");
  app.request();
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("malformed payloads do not activate pricing", () => {
  const app = agent();
  app.request(null);
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("cache warming cannot overwrite a foreground response's tier or request mode", async () => {
  const app = agent("gpt-6-astra", "ultrafast");
  app.request();
  await app.command("fast", "on");
  app.request({ model: "gpt-6-astra" }, false);
  app.report("default", "warm-response");
  const result = app.emit("message_end", { message: message("gpt-6-astra") });
  assert.equal(result.message.usage.cost.input, 700 * 60 / 1e6);
});

test("response IDs isolate reported foreground and cache-warming tiers", () => {
  const app = agent();
  app.request();
  app.report("default");
  app.request({ model: "gpt-6.1-sol" }, false);
  app.report("priority", "warm-response");
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("turning fast off during cache warming preserves the foreground estimate", async () => {
  const app = agent();
  app.request();
  await app.command("fast", "off");
  app.request({ model: "gpt-6.1-sol" }, false);
  app.report("default", "warm-response");
  assert.equal(app.emit("message_end", { message: message() }).message.usage.cost.input, 700 * 4 / 1e6);
});

test("a response without an initial ID matches its final reported tier", () => {
  const app = agent();
  app.request({ model: "gpt-6.1-sol" }, false);
  app.emit("message_start", { message: { ...message(), responseId: undefined } });
  app.request({ model: "gpt-6.1-sol" }, false);
  app.report("priority", "warm-response");
  app.report("default");
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("foreground message updates bind the response ID independently of warming", () => {
  const app = agent();
  app.request({ model: "gpt-6.1-sol" }, false);
  app.emit("message_start", { message: { ...message(), responseId: undefined } });
  app.emit("message_update", { message: message() });
  app.request({ model: "gpt-6.1-sol" }, false);
  app.report("priority", "warm-response");
  assert.equal(app.emit("message_end", { message: { ...message(), responseId: "warm-response" } }), undefined);
  assert.ok(app.emit("message_end", { message: message() }));
});

test("overlap before message_start leaves pricing unchanged instead of guessing", () => {
  const app = agent();
  app.request({ model: "gpt-6.1-sol" }, false);
  app.request({ model: "gpt-6.1-sol" }, false);
  app.emit("message_start", { message: message() });
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("Codex response.done honors the reported default tier", () => {
  const app = agent();
  app.request();
  app.report("default", "response-1", "response.done");
  assert.equal(app.emit("message_end", { message: message() }), undefined);
});

test("incomplete responses and cache-write tokens use long-context rates", () => {
  const app = agent();
  app.request();
  app.report("priority", "response-1", "response.incomplete");
  const msg = message();
  Object.assign(msg.usage, { input: 1, cacheRead: 0, cacheWrite: 272000, totalTokens: 272501 });
  msg.stopReason = "length";
  const result = app.emit("message_end", { message: msg }).message;
  assert.equal(result.usage.cost.cacheWrite, 272000 * 10 / 1e6);
  assert.equal(result.stopReason, "length");
});
