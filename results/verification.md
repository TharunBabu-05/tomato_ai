# Verification results

Run date: 2026-12-26 UTC. Environment: Windows, Node.js 24.22.3, local mock provider endpoints.

`node --test tests/*.test.js`: **2 tests passed, 0 failed**. The suite covers the single-origin edge, required eval hooks, chaos and 429 fallbacks, PII redaction before provider calls, team rate limits, SSE, tool calls, cache hits, async trace delivery, blocked topics, JSON-schema repair, route policy, prompt version promotion, a four-way eval run, and the refund agent updating the mock order database.

`node scripts/benchmark.mjs`: **50/50 streams completed**; p95 gateway overhead **2 ms**. Full numbers and methodology are in [metrics.json](metrics.json). The benchmark uses a local mock provider with a 40 ms delay. It does not prove live provider availability or production latency.

Live OpenAI and Gemini calls could not be run in this workspace because provider API keys were not provided. The GitHub CLI account reports invalid credentials, and no hosting target is configured. A public GitHub repository and live URL have therefore not been created or claimed.
