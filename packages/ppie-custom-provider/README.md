# ppie-custom-provider

```bash
pi install npm:@peachlife/ppie-custom-provider
```

A pi extension registering a generic OpenAI-compatible provider with dynamic model
discovery. Point it at any server speaking the OpenAI Chat Completions API: llama.cpp,
LM Studio, vLLM, Ollama's compatible endpoint, or a hosted gateway.

## Setup

```
/login ppie-custom-provider
```

Prompts for a server URL and an optional API key. Neither is validated or probed, so a
server that is not running yet is fine. The key goes to pi's credential store, never to a
config file. The URL is stored with the credential, and discovery only contacts a server
login configured, so a session that never logged in makes no network request.

## Commands

| Command | Effect |
| --- | --- |
| `/login ppie-custom-provider` | Set the server URL and API key |

No refresh command of its own. pi's `/model` picker refreshes every provider catalog
through `refreshModels`, as does login, logout, config reload, runtime key change, and
startup. No background polling.

## Configuration

Optional. Global config at `~/.pi/agent/openai-provider.json`, overridable per project at
`.pi/openai-provider.json`. Keys merge per field, project over global over defaults.
`openai-provider.example.json` lists every knob at its default value.

| Key | Meaning |
| --- | --- |
| `baseUrl` | Server URL used until `/login` overrides it. Also the login prompt's placeholder. |
| `discovery.enabled` | Fetch the catalog from the server. Off registers no models. |
| `discovery.path` | Catalog path appended to `baseUrl`. |
| `overflowPattern` | Extra context-overflow phrase to recognize. |
| `compat` | Per-field overrides on top of pi's compat detection. |
| `log.enabled` | Write provider wire traffic to `.pi/provider-payload.log`. |
| `log.maxBytes` | Rotate the log past this size. |

A malformed file warns and falls back to defaults rather than blocking startup.

### Deliberately not configurable

- `contextWindow` / `maxTokens`. The server reports them; when it omits `max_tokens`,
  this extension registers `maxTokens: 0` so pi sends no output cap and the server's
  own setting governs. When a limit is present, pi fits it into the remaining context
  window before sending the request. To cap output or fix a misreporting server, use
  pi's `models.json` per-model overrides (see **Limiting output per model** below).
- API key. Belongs in the credential store via `/login`, which is mode-restricted.
  Config files are not.
- Timeouts. pi's `httpIdleTimeoutMs` governs. A deadline invented here would sever
  legitimate long-running local generations.
- Headers. pi's `models.json` owns them, with `$VAR` interpolation and `!command` support.

## Limiting output per model

When a server declares no `max_tokens`, 0.2.0 registers `maxTokens: 0` so pi sends no
request cap and the server's own setting governs; a model stuck in a loop can keep
generating until the server stops it or the context fills. Restoring a catalog saved by
0.1.0 clears its invented `16384` fallback to `0`. To cap output per turn for a specific
model, set `maxTokens` directly under `modelOverrides.<model>` in pi's
`~/.pi/agent/models.json`:

```json
{
  "providers": {
    "ppie-custom-provider": {
      "modelOverrides": {
        "my-model": {
          "maxTokens": 32000
        }
      }
    }
  }
}
```

Do **not** put `maxTokens` inside `samplingParams`. pi forwards `samplingParams` keys as
extra request fields and still computes its own request cap (`max_tokens` or
`max_completion_tokens`) from the model's top-level `maxTokens` — leaving the model
uncapped with no warning.

## Compat detection

pi derives request-shape compatibility flags from the provider id and base URL, encoding
the quirks of roughly ten hosted gateways (OpenRouter, Together, DeepSeek, z.ai, Cerebras,
xAI, Moonshot, Chutes, Cloudflare, NVIDIA). This extension ships an empty `compat` block,
leaving that detection untouched.

Detection matches on hostname. Reaching a recognized gateway through a corporate proxy or
custom domain gives pi an unfamiliar hostname and the generic profile. Requests still
work, but gateway-specific routing preferences, cache-control format, and thinking format
are lost. State the flags yourself:

```json
{
  "baseUrl": "https://ai-proxy.internal.example.com/v1",
  "compat": {
    "thinkingFormat": "openrouter",
    "maxTokensField": "max_tokens",
    "supportsStrictMode": false
  }
}
```

Each field set here wins over detection. Setting flags you do not need is worse than
setting none, because a blanket block overrides correct detection for every gateway to fix one.

## Context overflow

pi recognizes common "context length exceeded" phrasings and responds by compacting and
retrying. For a server that words it differently, `overflowPattern` adds one more
case-insensitive phrase.

```json
{ "overflowPattern": "prompt exceeds maximum context" }
```

Additive. pi's own detection keeps working. An invalid expression is reported once at load
and ignored.

## Logging

Off by default, because provider payloads contain prompt content. Enable per-run with
`pi --ppie-custom-provider-log` or persistently with `log.enabled`. Output goes to
`.pi/provider-payload.log` with credential headers and prompt-bearing fields redacted.

## FAQ

### `Error: terminated` on long prompts

While the server prefills a long prompt it sends no response bytes, and a proxy
in front of it can expire the connection before the first token arrives.

Fix: raise the proxy's idle limit for the upstream response.

- Caddy: `write_idle` (1m default since 2.11.6) bounds how long the write to the
  client may stall, which covers waiting on the upstream's first byte. Raise it
  with `servers { timeouts { write_idle 10m } }` in global options, or per route
  with the `timeouts` directive (`write_timeout`); `-1s` disables it.
  `read_body_idle` governs the client's upload, not this stall.
- nginx: `proxy_read_timeout` (60s default) bounds the gap between two successive
  reads from the upstream, so a silent prefill longer than it closes the
  connection. `proxy_send_timeout` only matters if the upstream is slow to accept
  the request body.

Other proxies and tunnels have equivalent idle settings.

## Reference material

`test/api-coverage/` and `reference/` are unregistered. They describe a fictional
gateway and exist to keep pi's wider extension API surface visible and typechecked:
every `thinkingFormat` value, every `Api` type, the legacy and canonical OAuth
surfaces, a delegating `streamSimple`, and command, tool, UI and misc `ExtensionAPI`
coverage. Read the notes at the top of each file before copying them into a real
provider.

Design decisions are recorded in `docs/adr/`.
