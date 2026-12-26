# Tomato AI Platform

An OpenAI-compatible gateway, control plane, async trace worker, eval worker, and refund agent. The public edge serves all endpoints from one origin. No npm dependencies are required; Node.js 22+ is required.

## Run

1. Copy `.env.example` to `.env` and set `OPENAI_API_KEY`, `GEMINI_API_KEY`, and a strong `ADMIN_TOKEN`. Node does not load `.env` automatically: export these values in your shell or host environment.
2. Run `node src/start.js`.
3. Open `http://localhost:3000` for the admin dashboard.
4. Create a team in the dashboard. Copy the API key shown once.
5. Send chat requests to `http://localhost:3000/v1/chat/completions` with `Authorization: Bearer <team key>`.

PowerShell example:

```powershell
$env:OPENAI_API_KEY='...'
$env:GEMINI_API_KEY='...'
$env:ADMIN_TOKEN='choose-a-long-random-secret'
$env:ENABLE_EVAL_HOOKS='1'
node src/start.js
```

```powershell
$headers=@{Authorization='Bearer tom_...';'Content-Type'='application/json'}
$body='{"model":"auto","messages":[{"role":"user","content":"Say hello"}],"stream":false}'
Invoke-RestMethod -Uri http://localhost:3000/v1/chat/completions -Method Post -Headers $headers -Body $body
```

To run the refund agent, set `TOMATO_API_KEY` to a team key, then run `node src/agent.js TOM-1001`. It calls only the gateway for LLM work and uses its local mock order database for tools. Run it once per order; refunds are persisted.

## API

| Endpoint | Authentication | Purpose |
|---|---|---|
| `POST /v1/chat/completions` | Team key | Chat, SSE streaming, tools, `model: auto` |
| `GET /v1/models` | None | Configured model aliases |
| `POST /api/teams` | Admin token | Create team and one key |
| `PATCH /api/teams/:id` | Admin token | Change budget, RPM, policy, cache threshold/TTL, blocked topics |
| `POST /api/teams/:id/keys` | Admin token | Issue another key |
| `DELETE /api/keys/:id` | Admin token | Revoke key |
| `POST /api/teams/:id/routes` | Admin token | Map a request `route` to `cheapest`, `fastest`, or `quality` |
| `POST /api/prompts` | Admin token | Add a prompt version with `{{variable}}` placeholders |
| `POST /api/prompts/:id/:version/promote` | Admin token | Make a version live immediately |
| `POST /api/datasets` | Admin token | Store eval cases |
| `POST /api/evals`, `GET /api/evals/:id` | Admin token | Queue and view comparison runs |
| `GET /api/traces`, `GET /api/metrics` | Admin token | Traces and dashboard metrics |
| `POST /api/eval/team`, `GET /api/eval/providers` | None, only with `ENABLE_EVAL_HOOKS=1` | Required automated test hooks |

The chaos header is `X-Tomato-Chaos: fail-provider=openai` or `fail-provider=gemini`. The response includes `tomato.provider`, `tomato.fallback`, `tomato.cache_hit`, and `tomato.trace_id` for nonstreaming calls. Provider names are returned by `/api/eval/providers`. Unknown models, including `auto`, use the team's route policy. Explicit configured model names use that provider first and fall back on retryable failures.

Sample prompt and eval flow:

```json
{"id":"refund","template":"Answer {{tone}}. Follow the refund policy."}
```

Create versions by posting twice to `/api/prompts`; promote with `/api/prompts/refund/2/promote`. A chat request can set `prompt_id: "refund"` and `prompt_variables: {"tone":"briefly"}`. Create a dataset with cases shaped like `{"variables":{"tone":"briefly"},"input":"...","expected":"..."}`. Queue an eval with `{"dataset_id":"refund-cases","prompt_id":"refund","versions":[1,2],"providers":["openai","gemini"]}`. The runner reports accuracy, mean latency, and estimated INR cost for all four combinations.

## Verification and results

Run `node --test tests/*.test.js` for integration tests with local mock provider servers. Run `node scripts/benchmark.mjs` for 50 concurrent SSE streams. The benchmark writes [metrics.json](results/metrics.json). On this machine, 50/50 streams succeeded; gateway overhead p95 was **2 ms** with a local mock provider delayed 40 ms. This is a local result and does not measure real provider latency or hosted deployment behavior. See [verification.md](results/verification.md) for test coverage and limitations.

## Deployment

The [Dockerfile](Dockerfile) exposes port 3000. Configure the four environment values above and persist `DATA_DIR` on a mounted volume; all services in the container share the SQLite WAL database. The host must allow outbound calls to OpenAI and Gemini. Turn on `ENABLE_EVAL_HOOKS=1` for the hackathon evaluator. The eval hooks create real keys without authentication, so disable the flag after evaluation. Set `OPENAI_MODEL` and `GEMINI_MODEL` if your accounts use different model IDs. Price estimates in [config.js](src/config.js) are configurable code constants and should be updated to the provider's current INR rates before billing decisions.

The source is public at [TharunBabu-05/tomato_ai](https://github.com/TharunBabu-05/tomato_ai). The live control plane and gateway are at [https://13-235-137-171.sslip.io](https://13-235-137-171.sslip.io). The hosted instance has no OpenAI or Gemini API keys yet, so provider-backed chat calls will return `503` until those secrets are installed. The public health and evaluation hook endpoints are verified; live model calls are not.

The host uses an AWS Lightsail `micro_3_1` instance in `ap-south-1` with a static IP and persistent local storage. Caddy supplies HTTPS with automatic certificate renewal. [lightsail-user-data.sh](deploy/lightsail-user-data.sh) and [setup-https.sh](deploy/setup-https.sh) record the bootstrap steps. The instance bundle is $7/month in this region, plus provider calls and any transfer overage. Keep the instance running to preserve the live URL and local database.

The instance created a random admin token in `/etc/tomato.env`; a copy is saved only in this workspace's ignored `.secrets/admin-token.txt`. To activate live model calls, temporarily reopen SSH port 22 in Lightsail Networking, add `OPENAI_API_KEY` and `GEMINI_API_KEY` to `/etc/tomato.env` on the instance, run `sudo systemctl restart tomato`, then close port 22 again. Keep those values out of Git and request logs. The repository was verified public, with `main` as its default branch and a creation time after the brief opened.
