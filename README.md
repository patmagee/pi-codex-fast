# pi-codex-fast

A pi extension that turns on a faster inference tier for a model turn. It
supports Codex fast mode and ultra-fast mode, and Claude fast mode.

## Commands

- `/fast` toggles fast mode. `/fast on`, `/fast off`, and `/fast status` set or
  report it.
- `/ultrafast` toggles ultra-fast mode. `/ultrafast on`, `/ultrafast off`, and
  `/ultrafast status` set or report it.

Commands affect only the current agent session. Fast mode and ultra-fast mode
cannot both be on. Turning one on turns the other off.

## CLI flags

- `pi --fast` starts a session in fast mode.
- `pi --ultra-fast` starts a session in ultra-fast mode.

If you pass both flags, ultra-fast wins. Flags apply only at process startup,
not when you switch sessions or reload extensions.

## What each mode does

The extension changes the outgoing model request. It does not change any other
request.

### Codex

For the Codex reasoning models (provider `openai-codex`, and OpenAI API-key
provider `openai`), the extension sets the OpenAI `service_tier` request field:

- Fast mode sets `service_tier: "priority"`.
- Ultra-fast mode sets `service_tier: "ultrafast"`.

The extension requests both tiers for Sol and Astra models with IDs of the form
`gpt-<version>-sol` or `gpt-<version>-astra`, including future numeric versions.
It also requests both tiers for GPT-5.4, GPT-5.5, and GPT-5.6 models and their
variants. Spark models are excluded. For `gpt-6-luna`, it requests fast mode only.

OpenAI renamed Priority processing to Fast mode. `priority` is the working
value for fast mode on the ChatGPT authentication path. Fast mode charges
credits or tokens at a higher rate. Under a fast traffic ramp, OpenAI can drop a
request back to standard speed and report `service_tier: "default"`.

### Claude

For Claude (provider `anthropic`), fast mode sets the `speed: "fast"` request
field and adds the `fast-mode-2026-02-01` beta feature to the `anthropic-beta`
header.

Supported models: `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-8`.

Claude has no ultra-fast tier. Ultra-fast mode stays inactive for Claude models.

Your Anthropic account must have fast-mode access. The extension appends the
fast-mode flag to the prepared request's `betas` list. The Anthropic SDK converts
that list to the `anthropic-beta` header, preserving Pi's authentication and tool
flags. This avoids replacing those flags through a separate header override.

## Cost estimates

For new assistant responses, the extension replaces Pi's cost estimate with the
rates below when it requests a listed tier. These are user-supplied prices in US
dollars per million tokens, not verified billing data. Actual charges remain
under the provider's control.

| Tier | Model | Context | Input | Cached input | Cache writes | Output |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Fast | `gpt-6-astra` | Short | 20 | 2 | 25 | 100 |
| Fast | `gpt-6-astra` | Long | 40 | 4 | 50 | 150 |
| Fast | `gpt-6.1-sol` | Short | 4 | 0.20 | 5 | 20 |
| Fast | `gpt-6.1-sol` | Long | 8 | 0.40 | 10 | 30 |
| Fast | `gpt-6-luna` | Short | 0.20 | 0.02 | 0.25 | 1 |
| Fast | `gpt-6-luna` | Long | 0.40 | 0.04 | 0.50 | 1.50 |
| Ultra-fast | `gpt-6-astra` | Short | 60 | 6 | 75 | 300 |
| Ultra-fast | `gpt-6-astra` | Long | 120 | 12 | 150 | 450 |

Long context means **more than 272,000 prompt tokens**, including cached input
and cache writes. At exactly 272,000 tokens, short-context rates apply. Output
tokens do not affect this threshold. The selected rates apply to the whole
response, not just the tokens above the threshold.

When a Responses stream reports its service tier, that tier takes precedence
over the requested tier. Otherwise, the estimate uses the requested tier.
For default, unknown, or unpriced tiers and models, Pi's existing estimate stays
unchanged. In particular, this extension has no ultrafast price for Sol.

Costs update when the assistant response ends and are saved in the session.
Changing the mode during a response does not change that response's estimate.
Token counts, shared model prices, and earlier session messages stay unchanged.
These estimates do not cover separate background or tool-owned model calls.
Cache refreshes cannot replace the active response's pricing. If requests overlap
before the assistant message starts, the extension keeps Pi's existing estimate
because the request hooks do not expose request IDs.

## Inactive modes

A mode can be on but inactive when the extension does not support it for the
current model. The footer shows `(inactive)`, and the extension leaves the
request unchanged. Switch to a supported model to use the mode.

## Session scope

The mode stays in memory. Commands do not read or write global or project
settings. Old `pi-fast.mode` settings are ignored and left unchanged.

New, resumed, and forked sessions start with speed mode off. `/reload` also
resets it. Run `/fast on` or `/ultrafast on` again when needed. Other agents
do not inherit the current session's mode.

## Install

```
pi install npm:pi-codex-fast
```

Or load it locally for a single session:

```
pi -e ./extensions/fast-mode.ts
```
