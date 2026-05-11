# The Gate

**A multi-AI thesis auditor.** Submit any idea, decision, or argument and four AIs — Claude, GPT-4o, Gemini, and Grok — debate it across three structured rounds, stress-testing your reasoning from independent angles before arriving at a weighted consensus. Its job is catching the flaws in what you're about to commit to before you do.

## What it does

Most decisions fail not because the information was missing — but because the reasoning was never challenged. The Gate forces that challenge before you act.

Each submission runs through a 3-round structured debate:

- **Round 1 — Independent Positions:** All 4 AIs analyze your thesis independently with no cross-visibility. No groupthink.
- **Round 2 — Adversarial Rebuttal:** Each AI sees all Round 1 responses and must name the strongest opposing position before rebutting it. Peer nomination prevents self-serving critique.
- **Round 3 — Synthesis + Vote:** Each AI proposes a final refined position and casts a structured JSON vote with confidence score. The highest-weighted synthesis becomes the consensus.

Output includes the full debate transcript, consensus statement, confidence score, peer nominations, and falsification conditions for every position.

## Modes

| Mode | Prompt framing | Vote options |
|------|---------------|--------------|
| **Fresh** | Analyze this idea — what does it assume, where is it wrong, where does it lead? | — |
| **Refine** | Challenge this conclusion adversarially — what is missing, what assumption is wrong? | `stronger / weaker / reframe` |
| **Expand** | Follow this thread deeper — where does it lead, what does it imply? | `support / pivot / dead-end` |

**Grounded mode** appends a falsification requirement to every prompt — each AI must name the specific evidence that would overturn its position.

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org) v18 or higher
- API keys for at least one AI (all four recommended for full debate quality):
  - [Anthropic](https://console.anthropic.com) — Claude
  - [OpenAI](https://platform.openai.com) — GPT-4o
  - [Google AI Studio](https://aistudio.google.com) — Gemini
  - [xAI](https://console.x.ai) — Grok

### Option 1 — npx (no install)

```bash
npx the-gate
```

Opens http://localhost:3001 automatically.

### Option 2 — Clone and run

```bash
git clone https://github.com/your-username/the-gate.git
cd the-gate
npm install
```

**Windows:**
```powershell
.\start.ps1
```

**Linux / macOS:**
```bash
chmod +x start.sh
./start.sh
```

**Manual:**
```bash
node server.js
```

Then open **http://localhost:3001** in your browser.

### Option 3 — Docker

```bash
docker build -t the-gate .
docker run -p 3001:3001 the-gate
```

Then open **http://localhost:3001** in your browser.

### First use

1. Open http://localhost:3001
2. Enter your API keys in the settings panel — stored in browser localStorage, never logged server-side
3. Type any idea, decision, argument, or question into the input field
4. Choose depth: **Full** (all 3 rounds) or **Quick** (rounds 1 + 3, skips rebuttal)
5. Toggle **Grounded** to require each AI to name a falsification condition
6. Hit **Expand**

## API

### `POST /api/expand`

Run a full debate.

```json
{
  "idea": "Your thesis, question, or decision here",
  "depth": "full",
  "grounded": true,
  "keys": {
    "claude": "sk-ant-...",
    "gpt": "sk-...",
    "gemini": "AIza...",
    "grok": "xai-..."
  }
}
```

**Response:**
```json
{
  "id": "1234567890-your-idea-slug",
  "consensus": "The weighted consensus statement",
  "confidence": 82,
  "divergence": 91,
  "rounds": {
    "r1": { "claude": "...", "gpt": "...", "gemini": "...", "grok": "..." },
    "r2": { "claude": "...", "gpt": "...", "gemini": "...", "grok": "..." },
    "r3": {
      "claude": { "position": "...", "confidence": 78, "vote": "support", "key_insight": "..." }
    }
  },
  "nominations": { "grok": 3, "claude": 1 },
  "timestamp": "2026-05-11T03:27:28.350Z"
}
```

### `GET /api/expand/stream`

SSE stream — receives events as each round completes for real-time UI updates.

Query params mirror the POST body. Events: `capacity`, `response`, `consensus_check`, `complete`, `decay`, `error`

### `GET /api/ideas`

List all saved debate results.

### `GET /api/ideas/:id`

Get the full result for a specific debate.

### `POST /api/ideas/:id/notes`

Add a note to a saved debate.

```json
{ "text": "Your note here" }
```

### `GET /api/ping?ai=gemini&key=AIza...`

Diagnostic — test a single AI connection and return the raw response or error.

### `GET /api/info`

Returns server name, version, and endpoint schema.

## MCP Integration (Claude Code)

The Gate ships with an MCP server so you can run debates directly from Claude Code.

### Setup

Add to your Claude Code MCP config (`~/.claude/mcp_servers.json` or via `/mcp`):

```json
{
  "mcpServers": {
    "the-gate": {
      "command": "node",
      "args": ["/absolute/path/to/the-gate/mcp-server.js"]
    }
  }
}
```

### Available tools

| Tool | Description |
|------|-------------|
| `expand_idea` | Run a full 3-round debate on any idea |
| `list_ideas` | List all saved debate results |
| `get_idea` | Get a specific result by ID |
| `gate_status` | Check server health and AI availability |

## Confidence & Divergence

Each debate produces two scores stored in the result JSON and visible in the idea tree:

- **Convergence** — how much the four AIs agreed in Round 3. High convergence on a contested normative question may reflect shared training bias rather than truth. Low convergence means the AIs genuinely split — pay attention to why.
- **Divergence** — lexical distance between AI positions (Jaccard). A directional signal; semantic divergence is a planned improvement.

**Decay warning:** If convergence is high but divergence is also low, the system flags the result — the AIs likely started from similar positions and agreed strongly, which can reflect correlated bias rather than genuine insight.

## AI Models

| AI | Rounds 1 & 2 (fast) | Round 3 (full) |
|----|---------------------|----------------|
| Claude | claude-haiku-4-5 | claude-sonnet-4-6 |
| GPT-4o | gpt-4o-mini | gpt-4o |
| Gemini | gemini-2.5-flash | gemini-2.5-pro |
| Grok | grok (fast) | grok (full) |

Fast models in rounds 1–2 keep cost low. Full models are used only for final synthesis and vote.

## Performance

- All 4 AI calls run in parallel every round
- Claude prompt caching — repeated context costs ~10% of normal token price
- Hard token limits per round (320 / 240 / 350 for Claude; proportional for others)
- Early consensus detection — skips Round 3 if AIs already converge past threshold
- Connection pooling with keepAlive on all four providers

**Typical time:** 15–25 seconds for a full 3-round debate.

## Data Storage

Results are saved as JSON files in `ideas/`. No database required.

```
ideas/
└── 1778470048350-your-idea-slug.json
```

The `ideas/` directory is gitignored — your debates stay local.

## HTTPS (optional)

By default the server runs on HTTP. To enable HTTPS, place self-signed certificates in the project root:

```bash
openssl req -x509 -newkey rsa:2048 -keyout localhost-key.pem \
  -out localhost-cert.pem -days 365 -nodes \
  -subj "/CN=localhost"
```

The server detects them automatically on next start.

## Security

The Gate is designed to run on localhost only. A few things to be aware of:

- **API keys never leave your machine** — keys are stored in browser localStorage and sent directly to AI provider APIs. The local server proxies the requests but never logs or persists keys.
- **Do not expose the server to the public internet** — CORS is open (`*`) and there is no authentication. Run it on localhost only.
- **SSE stream passes keys as query parameters** — they will appear in browser history and any local HTTP logs. Use the POST endpoint (`/api/expand`) if this concerns you.
- **Ideas are stored locally** — debate results are saved as JSON files in `ideas/` and never transmitted anywhere.

## Project Structure

```
the-gate/
├── server.js          # Core API — debate orchestration engine
├── mcp-server.js      # MCP tool layer for Claude Code integration
├── index.html         # Web UI (single file, no build step)
├── package.json
├── start.ps1          # One-click launcher (Windows)
├── start.sh           # One-click launcher (Linux/macOS)
└── ideas/             # Saved debate results (JSON, gitignored)
```

## License

MIT — see [LICENSE](LICENSE)
