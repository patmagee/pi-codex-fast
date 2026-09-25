import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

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

// The change the extension makes to one outgoing request.
type SpeedPlan = {
  // Fields merged into the request body.
  payloadPatch: Record<string, unknown>;
  // Beta feature to add to the anthropic-beta header, when the provider needs one.
  betaHeader?: string;
};

// Codex reasoning model families that support the faster tiers.
// Keep explicit support for Astra alongside the GPT-5.4–5.6 families.
function isCodexSpeedModel(provider: string, modelId: string): boolean {
  if (provider !== "openai-codex" && provider !== "openai") return false;
  if (modelId.includes("spark")) return false; // Codex-Spark is its own fast model.
  return modelId === "gpt-6-astra" || /^gpt-5\.(4|5|6)(-|$)/.test(modelId);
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

  if (isCodexSpeedModel(provider, modelId)) {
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

export default function fastModeExtension(pi: ExtensionAPI): void {
  let speedMode: SpeedMode = "off";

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
    reloadState(ctx, event.reason === "startup");
  });

  pi.on("model_select", async (_event, ctx) => {
    updateStatus(ctx);
  });

  pi.on("before_provider_request", (event, ctx) => {
    if (speedMode === "off") return;
    const plan = planForContext(speedMode, ctx);
    if (!plan) return;
    const payload = asObject(event.payload);
    if (payload === null) return;
    const patched = { ...payload, ...plan.payloadPatch };
    if (plan.betaHeader) {
      // The Anthropic SDK turns betas into a header. Preserve Pi's auth and tool betas.
      const betas = Array.isArray(payload.betas) ? payload.betas : [];
      patched.betas = [...new Set([...betas, plan.betaHeader])];
    }
    return patched;
  });
}
