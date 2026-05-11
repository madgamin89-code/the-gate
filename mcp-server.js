'use strict'

const { Server }               = require('@modelcontextprotocol/sdk/server/index.js')
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js')
const { spawn }  = require('child_process')
const https      = require('https')
const path       = require('path')

const SERVER_URL = 'https://localhost:3001'
let mmServer     = null

// ── MCP server definition ─────────────────────────────────────────────────────
const server = new Server(
  { name: 'the-gate', version: '1.0.0' },
  { capabilities: { tools: {} } }
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'expand_idea',
      description: 'Run a multi-AI 3-round debate on an idea (Initial Positions → Rebuttal → Synthesis + Vote) and return a weighted consensus, confidence score, and full transcript.',
      inputSchema: {
        type: 'object',
        required: ['idea'],
        properties: {
          idea:  { type: 'string', description: 'The idea to expand and debate' },
          depth: { type: 'string', enum: ['full', 'quick'], description: 'full = 3 rounds | quick = rounds 1+3 only (default: full)' },
          keys: {
            type: 'object',
            description: 'API keys for each AI participant',
            properties: {
              claude: { type: 'string' },
              gpt:    { type: 'string' },
              gemini: { type: 'string' },
              grok:   { type: 'string' }
            }
          }
        }
      }
    },
    {
      name: 'list_ideas',
      description: 'List all previously expanded ideas with their consensus statements and confidence scores.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'get_idea',
      description: 'Retrieve the full expansion result for a specific idea including all debate rounds.',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', description: 'Idea ID returned by list_ideas or expand_idea' } }
      }
    },
    {
      name: 'gate_status',
      description: 'Check if The Gate server is running.',
      inputSchema: { type: 'object', properties: {} }
    }
  ]
}))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params
  switch (name) {
    case 'expand_idea':    return expandIdea(args)
    case 'list_ideas':     return listIdeas()
    case 'get_idea':       return getIdea(args.id)
    case 'gate_status': return getStatus()
    default: return { content: [{ type: 'text', text: 'Unknown tool: ' + name }], isError: true }
  }
})

// ── Server management ─────────────────────────────────────────────────────────

async function ensureServer() {
  try { await apiGet('/api/info'); return true } catch { return startServer() }
}

function startServer() {
  return new Promise(resolve => {
    mmServer = spawn('node', [path.join(__dirname, 'server.js')], {
      cwd: __dirname, detached: false, stdio: 'ignore'
    })
    mmServer.on('error', () => resolve(false))
    setTimeout(() => resolve(true), 3000)
  })
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function apiGet(endpoint) {
  return new Promise((resolve, reject) => {
    https.get(SERVER_URL + endpoint, { rejectUnauthorized: false }, res => {
      let data = ''
      res.on('data', d => data += d)
      res.on('end', () => { try { resolve(JSON.parse(data)) } catch(e) { reject(e) } })
    }).on('error', reject)
  })
}

function apiPost(endpoint, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req  = https.request(
      Object.assign(new URL(SERVER_URL + endpoint), {
        method: 'POST',
        rejectUnauthorized: false
      }),
      { method: 'POST', rejectUnauthorized: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      res => {
        let out = ''
        res.on('data', d => out += d)
        res.on('end', () => { try { resolve(JSON.parse(out)) } catch(e) { reject(e) } })
      }
    )
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

// ── Tool handlers ─────────────────────────────────────────────────────────────

async function expandIdea({ idea, depth = 'full', keys = {} }) {
  await ensureServer()
  try {
    const r = await apiPost('/api/expand', { idea, depth, keys })

    const lines = [
      `IDEA: ${r.idea}`,
      ``,
      `CONSENSUS: ${r.consensus}`,
      `CONFIDENCE: ${r.confidence}%`,
      `ROUNDS: ${r.skippedR3 ? '2 (early consensus)' : '3'}`,
      `SAVED AS: ${r.id}`,
      ``,
      `── Round 1 — Initial Positions ──`,
      ...Object.entries(r.rounds.r1).map(([ai, t]) => `[${ai.toUpperCase()}] ${t?.error ? '(error) ' + t.error : t}`)
    ]

    if (!r.skippedR3 && Object.keys(r.rounds.r2 || {}).length) {
      lines.push(``, `── Round 2 — Rebuttals ──`)
      lines.push(...Object.entries(r.rounds.r2).map(([ai, t]) => `[${ai.toUpperCase()}] ${t?.error ? '(error) ' + t.error : t}`))
    }

    if (Object.keys(r.rounds.r3 || {}).length) {
      lines.push(``, `── Round 3 — Synthesis ──`)
      lines.push(...Object.entries(r.rounds.r3).map(([ai, t]) =>
        `[${ai.toUpperCase()}] ${t?.error ? '(error) ' + t.error : (t?.position || t?.raw || JSON.stringify(t))}`
      ))
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] }
  } catch(e) {
    return { content: [{ type: 'text', text: 'Expansion failed: ' + e.message }], isError: true }
  }
}

async function listIdeas() {
  await ensureServer()
  try {
    const ideas = await apiGet('/api/ideas')
    if (!ideas.length) return { content: [{ type: 'text', text: 'No ideas saved yet.' }] }
    const text = ideas.map(i =>
      `[${i.id}]\n  Idea: ${i.idea}\n  Consensus: ${i.consensus}\n  Confidence: ${i.confidence}%\n  Date: ${i.timestamp}`
    ).join('\n\n')
    return { content: [{ type: 'text', text: text }] }
  } catch(e) {
    return { content: [{ type: 'text', text: 'Failed: ' + e.message }], isError: true }
  }
}

async function getIdea(id) {
  await ensureServer()
  try {
    const idea = await apiGet('/api/ideas/' + id)
    return { content: [{ type: 'text', text: JSON.stringify(idea, null, 2) }] }
  } catch(e) {
    return { content: [{ type: 'text', text: 'Failed: ' + e.message }], isError: true }
  }
}

async function getStatus() {
  try {
    await apiGet('/api/info')
    return { content: [{ type: 'text', text: 'The Gate server is RUNNING at ' + SERVER_URL }] }
  } catch {
    return { content: [{ type: 'text', text: 'The Gate server is STOPPED. Call expand_idea to auto-start.' }] }
  }
}

// ── Start ─────────────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch(console.error)
