# Architecture

```mermaid
flowchart LR
  Client --> Edge
  Edge --> Gateway
  Edge --> Control[Control plane and admin UI]
  Gateway --> SQLite[(SQLite WAL: teams, keys, budgets, cache, prompts)]
  Gateway --> OpenAI
  Gateway --> Gemini
  Gateway --> Queue[Append-only trace spool]
  Queue --> TraceWorker[Trace worker]
  TraceWorker --> TraceStore[(Trace table)]
  Control --> SQLite
  EvalWorker[Eval worker] --> SQLite
  EvalWorker --> OpenAI
  EvalWorker --> Gemini
  RefundAgent[Refund agent] --> Edge
  RefundAgent --> Orders[(Mock orders)]
```

## Request path

The gateway authenticates a SHA-256 digest of the bearer key, checks blocked topics, redacts phone/email/Aadhaar/PAN patterns, resolves the active prompt and route, then atomically reserves estimated tokens and INR under a SQLite `BEGIN IMMEDIATE` transaction. It checks a team-scoped cache for low-temperature, tool-free, nonstreaming calls. It calls a provider, retries retryable 429/5xx/timeouts with a short jittered backoff, then falls back. The first provider is chosen by `cheapest`, `fastest`, or `quality`; a route-specific override can replace the team default. The gateway reconciles the reservation with provider-reported usage. A failed request releases it.

Tracing leaves the hot path at an asynchronous `fs.appendFile` to an append-only NDJSON spool. The gateway never waits for the trace worker. The worker polls the spool, inserts records idempotently, and checkpoints its byte offset. Spool writes can be lost if the gateway process crashes before the asynchronous append completes. A bounded pending count prevents unbounded queue growth; overflow is counted in `/gateway/health`. At 10x traffic, SQLite's single writer and the trace spool are the first likely bottlenecks. Move reservations to Redis atomic scripts, data to Postgres, and traces to Redis Streams or Kafka before production scale.

The circuit breaker counts retryable provider failures. Three failures open a provider for 30 seconds. After the cooldown, one subsequent successful request resets it. A failed probe opens it again. Provider failures after SSE headers have been sent cannot be replayed to a second provider; fallback happens before streaming begins. The chaos hook injects a provider failure for one request without contacting that provider.

## Cache safety

The cache key includes redacted messages, tool definitions, response format, and temperature. Cache entries are isolated by team and expire after a configurable TTL. Requests with tools or higher temperature bypass it. Before a similarity hit, numeric and order-like identifiers must match exactly, and embeddings must come from the same model. The default embedding path calls OpenAI `text-embedding-3-small`, then Gemini `gemini-embedding-001`; a local token-vector fallback supports offline tests. Similarity still has semantic error risk, especially for subtle negation. Use a high threshold and disable the cache for high-stakes routes.

## Data model

`teams` holds policy and limits; `api_keys` holds only digests. `routes` maps named routes to policies. `reservations` guards in-flight budget usage. `rate_events` tracks key-level RPM. `cache` holds embeddings and responses. `prompts` holds immutable numbered versions and one active version. `eval_datasets` and `eval_runs` hold background evaluation work and reports. `traces` holds operational records, without message bodies. `orders` is an isolated mock table for the reference agent.

## Trade-offs and limits

- SQLite WAL lets the demo run without external services but limits write throughput and multi-host deployment.
- Prices are INR estimates in code. Provider usage token counts are used for reconciliation; exchange rates and provider prices require periodic updates.
- The trace pipeline is asynchronous and bounded, but the append-only spool needs rotation in a long-running deployment.
- Blocking topics uses exact case-insensitive phrases. It is easy to explain and test but cannot detect paraphrases.
- Redaction uses patterns, so unusual PII formats and Hindi-language context need stronger detectors.
- The eval accuracy metric is an expected-substring match, suitable for a demo dataset but not a semantic judge.
