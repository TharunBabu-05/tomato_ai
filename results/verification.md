# Verification results

Run date: 2026-12-26 UTC. Environment: Windows, Node.js 24.22.3, local mock provider endpoints.

`node --test tests/*.test.js`: **2 tests passed, 0 failed**. The suite covers the single-origin edge, required eval hooks, chaos and 429 fallbacks, PII redaction before provider calls, team rate limits, SSE, tool calls, cache hits, async trace delivery, blocked topics, JSON-schema repair, route policy, prompt version promotion, a four-way eval run, and the refund agent updating the mock order database.

`node scripts/benchmark.mjs`: **50/50 streams completed**; p95 gateway overhead **2 ms**. Full numbers and methodology are in [metrics.json](metrics.json). The benchmark uses a local mock provider with a 40 ms delay. It does not prove live provider availability or production latency.

The public repository remains available. The HTTPS endpoint was live briefly and is now offline after the owner requested deletion of paid hosting. While deployed, `/health`, `/api/eval/providers`, `/gateway/health`, and `/v1/models` returned HTTP 200 with normal TLS validation. Admin authentication returned 200, `POST /api/eval/team` returned 201, and the async trace worker recorded the test chat request. OpenAI and Gemini calls remain unverified because no provider API keys were available; the test chat returned `503 providers_unavailable`. See [deployment.json](deployment.json) for the historical deployment and deletion checks.
