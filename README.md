# pi-codex-fast

A pi extension that turns on a faster inference tier for a model turn. It
supports Codex fast mode and ultra-fast mode, and Claude fast mode.

## Commands

- `/fast` toggles fast mode. `/fast on`, `/fast off`, and `/fast status` set or
  report it.
- `/ultrafast` toggles ultra-fast mode. `/ultrafast on`, `/ultrafast off`, and
  `/ultrafast status` set or report it.

Fast mode and ultra-fast mode cannot both be on. Turning one on turns the other
off.

## CLI flags

- `pi --fast` starts a session in fast mode.
- `pi --ultra-fast` starts a session in ultra-fast mode.

If you pass both flags, ultra-fast wins.

## What each mode does

The extension changes the outgoing model request. It does not change any other
request.

### Codex

For the Codex reasoning models (provider `openai-codex`, and OpenAI API-key
provider `openai`), the extension sets the OpenAI `service_tier` request field:

- Fast mode sets `service_tier: "priority"`.
- Ultra-fast mode sets `service_tier: "ultrafast"`.

Supported models: `gpt-5.4`, `gpt-5.5`, `gpt-5.6-sol`, `gpt-5.6-terra`,
`gpt-5.6-luna`.

OpenAI renamed Priority processing to Fast mode. `priority` is the working
value for fast mode on the ChatGPT authentication path. Fast mode charges
credits or tokens at a higher rate. Under a fast traffic ramp, OpenAI can drop a
request back to standard speed and report `service_tier: "default"`.

### Claude

For Claude (provider `anthropic`), fast mode sets the `speed: "fast"` request
field and adds the `fast-mode-2026-02-01` beta feature to the `anthropic-beta`
header.

Supported models: `claude-opus-5`, `claude-opus-4-8`.

Claude has no ultra-fast tier. Ultra-fast mode stays inactive for Claude models.

Claude fast mode is a research preview. Your Anthropic account must be enrolled.
Without enrollment, the request returns HTTP 400
`speed: Extra inputs are not permitted`. On the Claude subscription
authentication path, pi controls the `anthropic-beta` header, so the beta
feature may not be added there. Claude fast mode is most reliable on an
Anthropic API-key provider that has fast-mode access.

## Inactive modes

A mode can be on but inactive when the current model does not support it. The
footer then shows the mode with `(inactive)`, and the request is left
unchanged. Switch to a supported model to make the mode take effect.

## Persistence

The mode is stored in the global pi settings file
(`$PI_CODING_AGENT_DIR/settings.json`, or `~/.pi/agent/settings.json`) under the
key `pi-fast.mode`. Allowed values are `off`, `fast`, and `ultrafast`. A project
settings file at `<cwd>/.pi/settings.json` can override the global mode. Writes
go to the global file.

## Install

```
pi install npm:pi-codex-fast
```

Or load it locally for a single session:

```
pi -e ./extensions/fast-mode.ts
```
