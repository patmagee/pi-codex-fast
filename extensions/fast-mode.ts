import type { ExtensionAPI, ExtensionContext, MessageEndEvent } from "@earendil-works/pi-coding-agent";

// Turns on a faster inference tier for a model turn.
//
// Codex (ChatGPT auth, provider "openai-codex" or an OpenAI API key provider):
//   fast      -> request field service_tier: "priority"
//   ultrafast -> request field service_tier: "ultrafast"
//
// Claude (provider "anthropic"):
//   fast      -> request field speed: "fast" plus beta header fast-mode-2026-02-01
//   ultrafast -> no ultra-fast tier exists for Claude, so it stays inactive
//
// The mode is kept in memory for the current session only.

const STATUS_KEY = "pi-fast";
const CLAUDE_FAST_BETA = "fast-mode-2026-02-01";

type SpeedMode = "off" | "fast" | "ultrafast";

type TokenRates = { input: number; cacheRead: number; cacheWrite: number; output: number };
type ContextRates = { short: TokenRates; long: TokenRates };

// User-supplied USD prices per million tokens. Long context is >272,000 prompt tokens.
const SPEED_PRICES: Record<string, Record<string, ContextRates>> = {
  priority: {
    "gpt-6-astra": {
      short: { input: 20, cacheRead: 2, cacheWrite: 25, output: 100 },
      long: { input: 40, cacheRead: 4, cacheWrite: 50, output: 150 },
    },
    "gpt-6.1-sol": {
      short: { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 },
      long: { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 30 },
    },
    "gpt-6-luna": {
      short: { input: 0.2, cacheRead: 0.02, cacheWrite: 0.25, output: 1 },
      long: { input: 0.4, cacheRead: 0.04, cacheWrite: 0.5, output: 1.5 },
    },
  },
  ultrafast: {
    "gpt-6-astra": {
      short: { input: 60, cacheRead: 6, cacheWrite: 75, output: 300 },
      long: { input: 120, cacheRead: 12, cacheWrite: 150, output: 450 },
    },
  },
};

type RequestPricing = {
  provider: string;
  model: string;
  requestedTier: string;
  reportedTier?: string;
  responseId?: string;
};

// The change the extension makes to one outgoing request.
type SpeedPlan = {
  // Fields merged into the request body.
  payloadPatch: Record<string, unknown>;
  // Beta feature to add to the anthropic-beta header, when the provider needs one.
  betaHeader?: string;
};

// Models eligible for the extension's Codex speed tiers.
function isCodexSpeedModel(provider: string, modelId: string): boolean {
  if (provider !== "openai-codex" && provider !== "openai") return false;
  if (modelId.includes("spark")) return false; // Codex-Spark is its own fast model.
  return modelId === "gpt-6.2-sol" || modelId === "gpt-6.1-sol" || modelId === "gpt-6-astra" ||
    /^gpt-5\.(4|5|6)(-|$)/.test(modelId);
}

// Claude models that support fast mode.
function isClaudeFastModel(provider: string, modelId: string): boolean {
  if (provider !== "anthropic") return false;
  return modelId === "claude-opus-5-5" || modelId === "claude-opus-5" || modelId === "claude-opus-4-8";
}

// Maps the active mode and model to a concrete request change.
// Returns null when the current model does not support the mode.
function resolvePlan(mode: SpeedMode, provider: string, modelId: string): SpeedPlan | null {
  if (mode === "off") return null;

  const lunaFast = modelId === "gpt-6-luna" && mode === "fast" &&
    (provider === "openai-codex" || provider === "openai");
  if (isCodexSpeedModel(provider, modelId) || lunaFast) {
    const tier = mode === "fast" ? "priority" : "ultrafast";
    return { payloadPatch: { service_tier: tier } };
  }

  if (isClaudeFastModel(provider, modelId)) {
    // Claude has fast mode only. It has no ultra-fast tier.
    if (mode !== "fast") return null;
    return { payloadPatch: { speed: "fast" }, betaHeader: CLAUDE_FAST_BETA };
  }

  return null;
}

function currentModelName(ctx: ExtensionContext): string | undefined {
  return ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
}

function planForContext(mode: SpeedMode, ctx: ExtensionContext): SpeedPlan | null {
  if (!ctx.model) return null;
  return resolvePlan(mode, ctx.model.provider, ctx.model.id);
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function modeLabel(mode: SpeedMode): string {
  if (mode === "fast") return "Fast";
  if (mode === "ultrafast") return "Ultra-fast";
  return "Off";
}

type AssistantMessage = Extract<MessageEndEvent["message"], { role: "assistant" }>;

function repriceMessage(message: AssistantMessage, pricing: RequestPricing): AssistantMessage | undefined {
  const tier = pricing.reportedTier ?? pricing.requestedTier;
  const prices = SPEED_PRICES[tier]?.[pricing.model];
  if (!prices) return;
  const usage = message.usage;
  // Pi excludes cache tokens from input. Output and reasoning do not affect this threshold.
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  const rates = promptTokens > 272_000 ? prices.long : prices.short;
  const cost = {
    input: usage.input * rates.input / 1e6,
    cacheRead: usage.cacheRead * rates.cacheRead / 1e6,
    cacheWrite: usage.cacheWrite * rates.cacheWrite / 1e6,
    output: usage.output * rates.output / 1e6,
    total: 0,
  };
  cost.total = cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
  return { ...message, usage: { ...usage, cost } };
}

function createPricingTracker(pi: ExtensionAPI) {
  let pending: RequestPricing | undefined;
  let foreground: RequestPricing | undefined;
  let requestsBeforeStart = 0;
  const reports = new Map<string, { provider: string; model: string; tier: string }>();
  const reset = () => {
    pending = foreground = undefined;
    requestsBeforeStart = 0;
    reports.clear();
  };
  pi.on("turn_start", reset);
  pi.on("agent_end", reset);

  pi.on("message_start", ({ message }) => {
    if (message.role !== "assistant") return;
    // Cache refreshes share provider hooks but do not emit assistant message events.
    // Without request IDs, overlapping requests before message_start are ambiguous.
    foreground = requestsBeforeStart === 1 ? pending : undefined;
    if (foreground) foreground.responseId = message.responseId;
    pending = undefined;
    requestsBeforeStart = 0;
  });

  pi.on("message_update", ({ message }) => {
    if (foreground && message.role === "assistant" && message.provider === foreground.provider && message.model === foreground.model) {
      foreground.responseId ??= message.responseId;
    }
  });

  pi.on("provider_stream_event", (event) => {
    const request = foreground ?? pending;
    if (!request || event.provider !== request.provider || event.model !== request.model) return;
    const data = asObject(event.data);
    if (!["response.completed", "response.done", "response.incomplete", "response.failed"].includes(String(data?.type))) return;
    const response = asObject(data?.response);
    if (typeof response?.id === "string" && typeof response.service_tier === "string") {
      reports.set(response.id, { provider: event.provider, model: event.model, tier: response.service_tier });
    }
  });

  pi.on("message_end", (event) => {
    const message = event.message;
    const pricing = foreground;
    if (!pricing || message.role !== "assistant" || message.provider !== pricing.provider || message.model !== pricing.model) return;
    if (pricing.responseId && message.responseId !== pricing.responseId) return;
    const report = reports.get(message.responseId ?? "");
    if (report?.provider === message.provider && report.model === message.model) pricing.reportedTier = report.tier;
    reset();
    const replacement = repriceMessage(message, pricing);
    if (replacement) return { message: replacement };
  });

  return {
    reset,
    prepareRequest(): void {
      pending = undefined;
      if (!foreground) requestsBeforeStart++;
    },
    start(payload: Record<string, unknown>, ctx: ExtensionContext): void {
      if (ctx.model && payload.model === ctx.model.id && typeof payload.service_tier === "string") {
        pending = { provider: ctx.model.provider, model: ctx.model.id, requestedTier: payload.service_tier };
      }
    },
  };
}

export default function fastModeExtension(pi: ExtensionAPI): void {
  let speedMode: SpeedMode = "off";
  const pricing = createPricingTracker(pi);

  function updateStatus(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    if (speedMode === "off") {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      return;
    }
    const active = planForContext(speedMode, ctx) !== null;
    const label = modeLabel(speedMode);
    const text = active ? label : `${label} (inactive)`;
    ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg(active ? "accent" : "dim", text));
  }

  function notifyState(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    if (speedMode === "off") {
      ctx.ui.notify("Speed mode off. Requests use the default tier.", "info");
      return;
    }
    const label = modeLabel(speedMode);
    const model = currentModelName(ctx) ?? "no active model";
    if (planForContext(speedMode, ctx) !== null) {
      ctx.ui.notify(`${label} mode on (${model}).`, "info");
      return;
    }
    ctx.ui.notify(`${label} mode on but inactive for ${model}.`, "info");
  }

  function setMode(mode: SpeedMode, ctx: ExtensionContext): void {
    speedMode = mode;
    updateStatus(ctx);
    notifyState(ctx);
  }

  // "on" / "off" / "status" / "" (toggle) for one mode.
  function applyCommand(mode: "fast" | "ultrafast", rawArgs: string, ctx: ExtensionContext): void {
    const arg = rawArgs.trim().toLowerCase();
    if (arg === "status") {
      notifyState(ctx);
      return;
    }
    if (arg === "on") {
      setMode(mode, ctx);
      return;
    }
    if (arg === "off") {
      setMode("off", ctx);
      return;
    }
    // No argument: toggle this mode.
    setMode(speedMode === mode ? "off" : mode, ctx);
  }

  function reloadState(ctx: ExtensionContext, includeStartupFlag: boolean): void {
    speedMode = "off";
    if (includeStartupFlag) {
      // --ultra-fast wins if both flags are passed.
      if (pi.getFlag("fast") === true) speedMode = "fast";
      if (pi.getFlag("ultra-fast") === true) speedMode = "ultrafast";
    }

    updateStatus(ctx);
  }

  pi.registerFlag("fast", {
    description: "Start with fast mode enabled",
    type: "boolean",
    default: false,
  });
  pi.registerFlag("ultra-fast", {
    description: "Start with ultra-fast mode enabled",
    type: "boolean",
    default: false,
  });

  pi.registerCommand("fast", {
    description: "Enable, toggle, or inspect fast mode (/fast [on|off|status])",
    getArgumentCompletions: (prefix: string) => {
      const items = ["on", "off", "status"].map((v) => ({ value: v, label: v }));
      const filtered = items.filter((i) => i.value.startsWith(prefix.trim().toLowerCase()));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args, ctx) => {
      applyCommand("fast", args, ctx);
    },
  });

  pi.registerCommand("ultrafast", {
    description: "Enable, toggle, or inspect ultra-fast mode (/ultrafast [on|off|status])",
    getArgumentCompletions: (prefix: string) => {
      const items = ["on", "off", "status"].map((v) => ({ value: v, label: v }));
      const filtered = items.filter((i) => i.value.startsWith(prefix.trim().toLowerCase()));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args, ctx) => {
      applyCommand("ultrafast", args, ctx);
    },
  });

  pi.on("session_start", (event, ctx) => {
    pricing.reset();
    reloadState(ctx, event.reason === "startup");
  });

  pi.on("model_select", async (_event, ctx) => {
    updateStatus(ctx);
  });

  pi.on("before_provider_request", (event, ctx) => {
    pricing.prepareRequest();
    if (speedMode === "off") return;
    const plan = planForContext(speedMode, ctx);
    if (!plan) return;
    const payload = asObject(event.payload);
    if (payload === null) return;
    const patched = { ...payload, ...plan.payloadPatch };
    pricing.start(patched, ctx);
    if (plan.betaHeader) {
      // The Anthropic SDK turns betas into a header. Preserve Pi's auth and tool betas.
      const betas = Array.isArray(payload.betas) ? payload.betas : [];
      patched.betas = [...new Set([...betas, plan.betaHeader])];
    }
    return patched;
  });
}
