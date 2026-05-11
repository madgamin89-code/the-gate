'use strict'

const https = require('https')
const http  = require('http')
const fs    = require('fs')
const path  = require('path')

const PORT      = 3001
const IDEAS_DIR = path.join(__dirname, 'ideas')

if (!fs.existsSync(IDEAS_DIR)) fs.mkdirSync(IDEAS_DIR, { recursive: true })

// ── Connection pools ──────────────────────────────────────────────────────────
const pool = {
  anthropic: new https.Agent({ keepAlive: true, maxSockets: 6 }),
  openai:    new https.Agent({ keepAlive: true, maxSockets: 6 }),
  xai:       new https.Agent({ keepAlive: true, maxSockets: 6 }),
  google:    new https.Agent({ keepAlive: true, maxSockets: 6 })
}

// ── Models ────────────────────────────────────────────────────────────────────
const MODELS = {
  fast: {
    claude: 'claude-haiku-4-5',
    gpt:    'gpt-4o-mini',
    gemini: 'gemini-2.5-flash',
    grok:   'grok-4.20-non-reasoning'
  },
  full: {
    claude: 'claude-sonnet-4-6',
    gpt:    'gpt-4o',
    gemini: 'gemini-2.5-pro',
    grok:   'grok-4.20-non-reasoning'
  }
}

const TOKEN_LIMITS = {
  r1: { claude: 320, gpt: 200, gemini: 1500, grok: 500 },
  r2: { claude: 240, gpt: 150, gemini: 1800, grok: 420 },
  r3: { claude: 350, gpt: 350, gemini: 3000, grok: 500 }
}
const CONSENSUS_THRESHOLD = 0.72

// ── AI personas ───────────────────────────────────────────────────────────────
const PERSONAS = {
  claude: 'You are Claude, an analytical AI. Be concise, nuanced, and identify non-obvious angles.',
  gpt:    'You are GPT-4o, a practical AI. Be concise, structured, and focus on actionable insights.',
  gemini: 'You are Gemini, a technical AI. Be concise, precise, and highlight technical considerations.',
  grok:   'You are Grok, a direct AI with personality. Be concise, honest, and challenge assumptions with wit.'
}

// ── AI call functions ─────────────────────────────────────────────────────────

function callClaude(prompt, system, apiKey, model, maxTokens, cacheOpts = {}) {
  const useCache     = cacheOpts === true || (cacheOpts && cacheOpts.cacheSystem)
  const parentCtx    = cacheOpts && cacheOpts.parentContext ? cacheOpts.parentContext : null

  return new Promise((resolve, reject) => {
    const systemContent = useCache
      ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }]
      : system

    // Two-layer cache: parent context cached separately from the round-specific prompt
    const userContent = parentCtx
      ? [{ type: 'text', text: parentCtx, cache_control: { type: 'ephemeral' } },
         { type: 'text', text: prompt }]
      : useCache
        ? [{ type: 'text', text: prompt, cache_control: { type: 'ephemeral' } }]
        : prompt

    const body = JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: systemContent,
      messages: [{ role: 'user', content: userContent }]
    })

    const req = https.request({
      hostname: 'api.anthropic.com',
      port: 443,
      path: '/v1/messages',
      method: 'POST',
      agent: pool.anthropic,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31',
        'Content-Length': Buffer.byteLength(body)
      }
    }, res => {
      let data = ''
      res.on('data', d => data += d)
      res.on('end', () => {
        try { resolve(JSON.parse(data).content[0].text) }
        catch(e) { reject(new Error('Claude parse error: ' + data.slice(0, 200))) }
      })
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function callOpenAICompat(prompt, system, apiKey, model, maxTokens, hostname, agentKey) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user',   content: prompt }
      ]
    })

    const req = https.request({
      hostname,
      port: 443,
      path: '/v1/chat/completions',
      method: 'POST',
      agent: pool[agentKey],
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey,
        'Content-Length': Buffer.byteLength(body)
      }
    }, res => {
      let data = ''
      res.on('data', d => data += d)
      res.on('end', () => {
        try { resolve(JSON.parse(data).choices[0].message.content) }
        catch(e) { reject(new Error(agentKey + ' parse error: ' + data.slice(0, 200))) }
      })
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function callGemini(prompt, system, apiKey, model, maxTokens) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: maxTokens }
    })

    const req = https.request({
      hostname: 'generativelanguage.googleapis.com',
      port: 443,
      path: `/v1beta/models/${model}:generateContent?key=${apiKey}`,
      method: 'POST',
      agent: pool.google,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let data = ''
      res.on('data', d => data += d)
      res.on('end', () => {
        try {
          const j         = JSON.parse(data)
          const candidate = j.candidates[0]
          const parts     = candidate?.content?.parts
          if (!parts) {
            const reason = candidate?.finishReason || 'unknown'
            reject(new Error(`Gemini: no content (finishReason: ${reason})`))
            return
          }
          resolve(parts.map(p => p.text).join(''))
        }
        catch(e) { reject(new Error('Gemini parse error: ' + data.slice(0, 1000))) }
      })
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function callAI(ai, prompt, system, apiKey, model, maxTokens, cacheOpts = {}) {
  if (!apiKey) return Promise.reject(new Error('No API key for ' + ai))
  switch (ai) {
    case 'claude': return callClaude(prompt, system, apiKey, model, maxTokens, cacheOpts)
    case 'gpt':    return callOpenAICompat(prompt, system, apiKey, model, maxTokens, 'api.openai.com', 'openai')
    case 'grok':   return callOpenAICompat(prompt, system, apiKey, model, maxTokens, 'api.x.ai', 'xai')
    case 'gemini': return callGemini(prompt, system, apiKey, model, maxTokens)
    default:       return Promise.reject(new Error('Unknown AI: ' + ai))
  }
}

// ── Prompts ───────────────────────────────────────────────────────────────────

const PROMPTS = {
  fresh: {
    r1: idea =>
      `Analyze this idea in 2-3 sentences. State your honest initial position — what is genuinely strongest about it and what is its most critical flaw or hidden assumption?\n\nIdea: "${idea}"`,
    r2: (idea, r1Summary) =>
      `Idea being debated: "${idea}"\n\nRound 1 positions:\n${r1Summary}\n\nFirst line: "Strongest R1: [name one of the OTHER AIs, not yourself] — [one phrase why it has the most substance]"\nThen in 1-2 sentences: what assumption is every position making without questioning it? Push back on where this debate is heading — what is everyone getting wrong or ignoring?`,
    r3: (idea, summary) =>
      `Idea being debated: "${idea}"\n\nDebate so far:\n${summary}\n\nReturn JSON only: { "position": "your final 2-sentence stance", "confidence": 0-100, "vote": "support|modify|reject", "key_insight": "single most important takeaway — the insight that would be lost if this debate never happened" }`,
    consensus: (idea, summary) =>
      `Based on this multi-AI debate about "${idea}":\n\n${summary}\n\nWrite a single 2-3 sentence consensus that captures the strongest agreed-upon conclusion AND the most important unresolved tension. Be direct.`
  },
  refine: {
    r1: seed =>
      `The following conclusion was reached in a prior debate: "${seed}"\n\nIn 2-3 sentences, challenge it ruthlessly — what critical assumption does it take for granted, what evidence would falsify it, and how would you reframe or fundamentally overturn it?`,
    r2: (seed, r1Summary) =>
      `Conclusion under challenge: "${seed}"\n\nCritiques so far:\n${r1Summary}\n\nFirst line: "Sharpest critique: [name one of the OTHER AIs, not yourself] — [one phrase why it cuts deepest]"\nThen in 1-2 sentences: what flaw or assumption does even the sharpest critique fail to surface?`,
    r3: (seed, summary) =>
      `Given these challenges to: "${seed}"\n\nDebate:\n${summary}\n\nReturn JSON only: { "position": "your refined conclusion in 2 sentences", "confidence": 0-100, "vote": "stronger|weaker|reframe", "key_insight": "single most important insight that changes how you'd act on this conclusion" }`,
    consensus: (seed, summary) =>
      `Based on this debate challenging: "${seed}"\n\n${summary}\n\nWrite a refined 2-3 sentence conclusion that directly addresses the strongest criticism and states what still remains unresolved. Be direct.`
  },
  expand: {
    r1: (seed, sourceAI) =>
      `In a prior debate, one perspective stood out: "${seed}" (raised by ${sourceAI.toUpperCase()}).\n\nIn 2-3 sentences, follow this thread as far as it goes — where does it lead, what does it imply for adjacent problems, and what surprising or non-obvious direction does it open?`,
    r2: (seed, r1Summary, sourceAI) =>
      `Thread being explored (from ${sourceAI.toUpperCase()}): "${seed}"\n\nOthers exploring this thread:\n${r1Summary}\n\nFirst line: "Most promising direction: [name one of the OTHER AIs, not yourself] — [one phrase why]"\nThen in 1-2 sentences: what assumption is limiting where every response is willing to go, and what direction remains completely unexplored?`,
    r3: (seed, summary, sourceAI) =>
      `Synthesise the most promising direction from this thread (originally from ${sourceAI.toUpperCase()}): "${seed}"\n\nDebate:\n${summary}\n\nReturn JSON only: { "position": "the direction worth pursuing in 2 sentences", "confidence": 0-100, "vote": "support|pivot|dead-end", "key_insight": "single most important takeaway — the thing that would be missed without following this branch" }`,
    consensus: (seed, summary, sourceAI) =>
      `Based on this exploration of the thread from ${sourceAI.toUpperCase()}: "${seed}"\n\n${summary}\n\nWrite a 2-3 sentence synthesis of the most valuable direction and the key tension that still needs resolving. Be direct.`
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function compressRound(responses) {
  return Object.entries(responses)
    .filter(([, v]) => v && !v.error)
    .map(([ai, text]) => `[${ai.toUpperCase()}]: ${String(text).slice(0, 300)}`)
    .join('\n\n')
}

function compressResponse(ai, text) {
  return `[${ai.toUpperCase()}]: ${String(text).slice(0, 300)}`
}

function compressParent(ideaData) {
  const parts = [`Original idea: "${ideaData.idea}"`]
  if (ideaData.consensus) parts.push(`Prior consensus: "${ideaData.consensus}"`)
  const insights = Object.values(ideaData.rounds?.r3 || {})
    .filter(v => v && v.key_insight).map(v => v.key_insight).slice(0, 2)
  if (insights.length) parts.push(`Key insights: ${insights.join(' | ')}`)
  return parts.join('\n')
}

function parseNomination(text) {
  const lower = text.toLowerCase()
  const ais = ['claude', 'gpt', 'gemini', 'grok']
  // Explicit nomination patterns
  const patterns = [
    /strongest r1[:\s]+([a-z]+)/i,
    /sharpest critique[:\s]+([a-z]+)/i,
    /most promising[:\s]+([a-z]+)/i,
    /most substantive[:\s]+([a-z]+)/i,
    /highest.signal[:\s]+([a-z]+)/i,
    /\[([a-z]+)\s*—/i
  ]
  for (const pat of patterns) {
    const m = text.match(pat)
    if (m && ais.includes(m[1].toLowerCase())) return m[1].toLowerCase()
  }
  // Fallback: first AI name mentioned in opening 150 chars
  const opening = lower.slice(0, 150)
  return ais.find(ai => opening.includes(ai)) || null
}

function scoreResponseQuality(text) {
  if (!text || typeof text !== 'string' || text.length < 60) return 0.1
  const lower = text.toLowerCase()
  const agreementPenalty = ['i agree', 'i concur', 'similarly,', 'likewise,', 'as others noted', 'as mentioned']
    .filter(p => lower.includes(p)).length * 0.15
  const specificityBonus = (lower.match(/\b(because|however|but|specifically|the key|the real|critically|importantly|the assumption|the flaw)\b/g) || []).length * 0.08
  const lengthScore = Math.min(1, text.length / 400)
  return Math.max(0.1, Math.min(1, lengthScore + specificityBonus - agreementPenalty))
}

function scoreDivergence(r1Responses) {
  const stopwords = new Set(['that','this','with','from','they','have','been','will','would','could','should','about','their','there','which','these','those','were','what','idea','also'])
  const texts = Object.entries(r1Responses)
    .filter(([, v]) => v && !v.error)
    .map(([ai, text]) => ({ ai, words: new Set((String(text).toLowerCase().match(/\b[a-z]{4,}\b/g) || []).filter(w => !stopwords.has(w))) }))
  if (texts.length < 2) return 0
  let total = 0, count = 0
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const intersection = [...texts[i].words].filter(w => texts[j].words.has(w)).length
      const union = new Set([...texts[i].words, ...texts[j].words]).size
      total += union > 0 ? 1 - (intersection / union) : 0
      count++
    }
  }
  return count > 0 ? Math.round((total / count) * 100) : 0
}

function detectBestBranch(r1Responses, consensus, nominations = {}) {
  // Prefer the most peer-nominated AI — three AIs independently judging
  // one position as strongest is a better signal than lexical distance.
  const nominated = Object.entries(nominations).sort((a, b) => b[1] - a[1])
  if (nominated.length && nominated[0][1] > 0) {
    // On a tie, fall through to Jaccard to pick the most consensus-distant among tied AIs
    const topVotes = nominated[0][1]
    const tied = nominated.filter(([, v]) => v === topVotes).map(([ai]) => ai)
    if (tied.length === 1) return tied[0]
    // Tiebreak: most lexically distant from consensus
    if (consensus) {
      const stopwords = new Set(['that','this','with','from','they','have','been','will','would','could','should'])
      const consensusWords = new Set((consensus.toLowerCase().match(/\b[a-z]{4,}\b/g) || []).filter(w => !stopwords.has(w)))
      let lowestOverlap = 1, bestAI = tied[0]
      for (const ai of tied) {
        const text = r1Responses[ai]
        if (!text || text.error) continue
        const words = new Set((String(text).toLowerCase().match(/\b[a-z]{4,}\b/g) || []).filter(w => !stopwords.has(w)))
        const overlap = consensusWords.size > 0 ? [...words].filter(w => consensusWords.has(w)).length / consensusWords.size : 0
        if (overlap < lowestOverlap) { lowestOverlap = overlap; bestAI = ai }
      }
      return bestAI
    }
    return tied[0]
  }

  // Fallback: lowest lexical overlap with consensus (old behaviour, used
  // only when no nominations exist e.g. quick-depth runs).
  if (!consensus) return null
  const stopwords = new Set(['that','this','with','from','they','have','been','will','would','could','should'])
  const consensusWords = new Set(
    (consensus.toLowerCase().match(/\b[a-z]{4,}\b/g) || []).filter(w => !stopwords.has(w))
  )
  let lowestOverlap = 1, bestAI = null
  for (const [ai, text] of Object.entries(r1Responses)) {
    if (!text || text.error) continue
    const words = new Set((String(text).toLowerCase().match(/\b[a-z]{4,}\b/g) || []).filter(w => !stopwords.has(w)))
    const overlap = consensusWords.size > 0
      ? [...words].filter(w => consensusWords.has(w)).length / consensusWords.size
      : 0
    if (overlap < lowestOverlap) { lowestOverlap = overlap; bestAI = ai }
  }
  return bestAI
}

function scoreAgreement(responses) {
  const stopwords = new Set(['that','this','with','from','they','have','been','will','would','could','should','about','their','there','which','these','those','were','what'])
  const texts = Object.values(responses).filter(v => v && !v.error).map(t => String(t).toLowerCase())
  if (texts.length < 2) return 0

  const wordSets = texts.map(t =>
    new Set((t.match(/\b[a-z]{4,}\b/g) || []).filter(w => !stopwords.has(w)))
  )

  let total = 0, count = 0
  for (let i = 0; i < wordSets.length; i++) {
    for (let j = i + 1; j < wordSets.length; j++) {
      const intersection = [...wordSets[i]].filter(w => wordSets[j].has(w)).length
      const union = new Set([...wordSets[i], ...wordSets[j]]).size
      total += union > 0 ? intersection / union : 0
      count++
    }
  }
  return count > 0 ? total / count : 0
}

function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/-$/, '')
}

function saveIdea(result) {
  const filepath = path.join(IDEAS_DIR, result.id + '.json')
  fs.writeFileSync(filepath, JSON.stringify(result, null, 2))
  return filepath
}

// ── Capacity check ────────────────────────────────────────────────────────────

const PING_TOKENS = { claude: 5, gpt: 5, gemini: 500, grok: 5 }

async function checkCapacity(activeAIs, keys) {
  const results = await Promise.all(activeAIs.map(async ai => {
    try {
      await callAI(ai, 'Reply with the word OK.', PERSONAS[ai], keys[ai], MODELS.fast[ai], PING_TOKENS[ai])
      return { ai, ok: true }
    } catch(e) {
      return { ai, ok: false, reason: e.message.slice(0, 120) }
    }
  }))
  return results
}

// ── Round 3 runner ────────────────────────────────────────────────────────────

async function runRound3(result, debateSummary, keys, activeAIs, emit, parentContext = null, grounded = false) {
  const mode      = result.mode || 'fresh'
  const seed      = result.seed || result.idea
  const sourceAI  = result.seedSource || ''
  const prompts   = PROMPTS[mode] || PROMPTS.fresh

  emit('round', { round: 3, status: 'start' })

  const r3Results = await Promise.all(activeAIs.map(async ai => {
    try {
      const basePrompt = prompts.r3(seed, debateSummary, sourceAI)
      const prompt = grounded ? basePrompt + GROUNDING_SUFFIX.r3 : basePrompt
      const cache  = ai === 'claude' ? { cacheSystem: true, parentContext } : {}
      const raw    = await callAI(ai, prompt, PERSONAS[ai], keys[ai], MODELS.full[ai], TOKEN_LIMITS.r3[ai], cache)
      let parsed = {}
      try { parsed = JSON.parse((raw.match(/\{[\s\S]*\}/) || ['{}'])[0]) } catch {}
      result.rounds.r3[ai] = { raw, ...parsed }
      emit('response', { round: 3, ai, text: raw, parsed })
      // If JSON parse failed but we got text, use confidence 50 so it still contributes
      const confidence = parsed.confidence || (raw && raw.length > 20 ? 50 : 0)
      return { ai, confidence, position: parsed.position || raw, vote: parsed.vote }
    } catch(e) {
      result.rounds.r3[ai] = { error: e.message }
      emit('error', { round: 3, ai, error: e.message })
      return { ai, confidence: 0 }
    }
  }))

  const valid = r3Results.filter(r => r.confidence > 0)
  if (valid.length > 0) {
    const top = valid.sort((a, b) => b.confidence - a.confidence)[0]
    result.consensus  = top.position
    result.confidence = Math.round(valid.reduce((s, r) => s + r.confidence, 0) / valid.length)
  } else if (keys.claude && debateSummary) {
    // All R3 responses failed — synthesize from R1/R2 debate using Claude
    emit('round', { round: 3, status: 'fallback', reason: 'all synthesis calls failed' })
    try {
      const fallbackPrompt = (PROMPTS[mode] || PROMPTS.fresh).consensus(seed, debateSummary, sourceAI)
      result.consensus  = await callClaude(fallbackPrompt, PERSONAS.claude, keys.claude, MODELS.full.claude, TOKEN_LIMITS.r3.claude, { cacheSystem: true, parentContext })
      result.confidence = 30
    } catch(e) {
      result.consensus = 'Synthesis failed — review debate transcript above.'
    }
  }
}

// ── Orchestrator ──────────────────────────────────────────────────────────────

function parseFalsification(text, round) {
  if (!text || typeof text !== 'string') return null
  const prefix = round === 'r2' ? 'Undermined by:' : 'Falsified by:'
  const idx = text.indexOf(prefix)
  if (idx === -1) return null
  return text.slice(idx + prefix.length).trim().split('\n')[0].trim() || null
}

const GROUNDING_SUFFIX = {
  r1: '\nEnd with one sentence starting "Falsified by:" — what single piece of evidence would change your position.',
  r2: '\nEnd with one sentence starting "Undermined by:" — what would invalidate the direction this debate is heading.',
  r3: ' Add a "falsification" field to the JSON: one sentence on what evidence would overturn this conclusion.'
}

async function expandIdea({ idea, depth = 'full', mode = 'fresh', parentId = null, seed = null, seedSource = null, grounded = false, keys = {}, onProgress }) {
  let activeAIs = ['claude', 'gpt', 'gemini', 'grok'].filter(ai => keys[ai] && MODELS.fast[ai])
  if (activeAIs.length === 0) throw new Error('No API keys provided')

  // Capacity check — ping all AIs in parallel before committing to the debate
  const capacityResults = await checkCapacity(activeAIs, keys)
  const failed    = capacityResults.filter(r => !r.ok)
  const available = capacityResults.filter(r => r.ok).map(r => r.ai)
  onProgress && onProgress('capacity', { results: capacityResults, available, failed: failed.map(r => ({ ai: r.ai, reason: r.reason })) })
  if (available.length === 0) throw new Error('All AI providers failed capacity check — verify your API keys and try again')
  activeAIs = available

  const prompts      = PROMPTS[mode] || PROMPTS.fresh
  const effectiveSeed = seed || idea
  const displayIdea  = idea || seed

  // Load and compress parent context for two-layer caching
  let parentContext = null
  if (parentId) {
    try {
      const parentData = JSON.parse(fs.readFileSync(path.join(IDEAS_DIR, parentId + '.json')))
      parentContext = compressParent(parentData)
    } catch {}
  }

  const result = {
    id:         `${Date.now()}-${slugify(displayIdea)}`,
    idea:       displayIdea,
    mode,
    parentId,
    seedSource,
    depth,
    timestamp:  new Date().toISOString(),
    aiCount:    activeAIs.length,
    rounds:     { r1: {}, r2: {}, r3: {} },
    consensus:  null,
    confidence: 0,
    skippedR3:  false
  }
  if (seed) result.seed = seed

  const emit = (event, data) => onProgress && onProgress(event, data)

  // ── Round 1: parallel, independent — compress each response on arrival ────
  emit('round', { round: 1, status: 'start', ais: activeAIs, mode })

  const r1Compressed = {}
  await Promise.all(activeAIs.map(async ai => {
    try {
      const basePrompt = mode === 'expand'
        ? prompts.r1(effectiveSeed, seedSource || 'unknown')
        : prompts.r1(effectiveSeed)
      const prompt = grounded ? basePrompt + GROUNDING_SUFFIX.r1 : basePrompt
      const cache  = ai === 'claude' ? { cacheSystem: true, parentContext } : {}
      const text   = await callAI(ai, prompt, PERSONAS[ai], keys[ai], MODELS.fast[ai], TOKEN_LIMITS.r1[ai], cache)
      result.rounds.r1[ai] = text
      r1Compressed[ai]     = compressResponse(ai, text)   // compress immediately on arrival
      emit('response', { round: 1, ai, text, falsification: grounded ? parseFalsification(text, 'r1') : null })
    } catch(e) {
      result.rounds.r1[ai] = { error: e.message }
      emit('error', { round: 1, ai, error: e.message })
    }
  }))

  // Score for display only — no filtering, debate defines its own quality
  const qualityScores = {}
  for (const [ai, text] of Object.entries(result.rounds.r1)) {
    if (!text || text.error) continue
    qualityScores[ai] = scoreResponseQuality(String(text))
  }
  const divergenceScore = scoreDivergence(result.rounds.r1)
  emit('quality', { round: 1, scores: qualityScores, divergence: divergenceScore, lowSignal: [] })

  const r1Summary = Object.values(r1Compressed).join('\n\n')

  if (depth === 'quick') {
    await runRound3(result, r1Summary, keys, activeAIs, emit, parentContext, grounded)
  } else {
    // ── Round 2: parallel, cross-visible ──────────────────────────────────
    emit('round', { round: 2, status: 'start' })

    const r2Compressed = {}
    await Promise.all(activeAIs.map(async ai => {
      try {
        const basePrompt = mode === 'expand'
          ? prompts.r2(effectiveSeed, r1Summary, seedSource || 'unknown')
          : prompts.r2(effectiveSeed, r1Summary)
        const prompt = grounded ? basePrompt + GROUNDING_SUFFIX.r2 : basePrompt
        const cache  = ai === 'claude' ? { cacheSystem: true, parentContext } : {}
        const text   = await callAI(ai, prompt, PERSONAS[ai], keys[ai], MODELS.fast[ai], TOKEN_LIMITS.r2[ai], cache)
        result.rounds.r2[ai] = text
        r2Compressed[ai]     = compressResponse(ai, text)
        emit('response', { round: 2, ai, text, falsification: grounded ? parseFalsification(text, 'r2') : null })
      } catch(e) {
        result.rounds.r2[ai] = { error: e.message }
        emit('error', { round: 2, ai, error: e.message })
      }
    }))

    // ── Consensus check ────────────────────────────────────────────────────
    const score          = scoreAgreement(result.rounds.r2)
    const convergencePct = Math.round(score * 100)
    emit('consensus_check', { score: convergencePct, threshold: Math.round(CONSENSUS_THRESHOLD * 100) })

    // ── Confidence decay signal ────────────────────────────────────────────
    // Low divergence + high convergence = converged without genuine conflict.
    // Most trustworthy-looking output may be least trustworthy.
    if (divergenceScore < 40 && convergencePct > 75) {
      result.decayWarning = true
      emit('decay', { convergence: convergencePct, divergence: divergenceScore })
    }

    // Parse nominations from R2 — let the debate define its own quality standards
    const nominations = {}
    for (const [, text] of Object.entries(result.rounds.r2)) {
      if (!text || text.error) continue
      const nominated = parseNomination(String(text))
      if (nominated) nominations[nominated] = (nominations[nominated] || 0) + 1
    }
    result.nominations = nominations
    emit('nominations', { nominations })

    // Build weighted R3 context — most-nominated R1 positions listed first
    const sortedR1 = activeAIs
      .filter(ai => result.rounds.r1[ai] && !result.rounds.r1[ai].error)
      .sort((a, b) => (nominations[b] || 0) - (nominations[a] || 0))
    const weightedR1 = sortedR1.map(ai => {
      const votes = nominations[ai] || 0
      const tag = votes > 0 ? `[${ai.toUpperCase()} — nominated by ${votes}]` : `[${ai.toUpperCase()}]`
      return `${tag}: ${String(result.rounds.r1[ai]).slice(0, 300)}`
    }).join('\n\n')

    const r2Summary     = Object.values(r2Compressed).join('\n\n')
    const debateSummary = `Round 1 (peer-weighted):\n${weightedR1}\n\nRound 2 analysis:\n${r2Summary}`

    if (score >= CONSENSUS_THRESHOLD) {
      result.skippedR3  = true
      result.confidence = Math.round(score * 100)
      emit('round', { round: 3, status: 'skip', reason: 'consensus reached', confidence: result.confidence })

      const consensusPrompt = mode === 'expand'
        ? prompts.consensus(effectiveSeed, debateSummary, seedSource || 'unknown')
        : prompts.consensus(effectiveSeed, debateSummary)
      try {
        result.consensus = await callClaude(
          consensusPrompt, PERSONAS.claude,
          keys.claude, MODELS.full.claude, TOKEN_LIMITS.r3.claude,
          { cacheSystem: true, parentContext }
        )
      } catch(e) {
        result.consensus = 'Consensus reached but synthesis failed: ' + e.message
      }
    } else {
      await runRound3(result, debateSummary, keys, activeAIs, emit, parentContext, grounded)
    }
  }

  const bestBranchAI  = detectBestBranch(result.rounds.r1, result.consensus, result.nominations || {})
  const divergence    = scoreDivergence(result.rounds.r1)
  result.divergence   = divergence
  saveIdea(result)
  emit('complete', { id: result.id, consensus: result.consensus, confidence: result.confidence, bestBranchAI, mode, divergence })
  return result
}

// ── HTTP handlers ─────────────────────────────────────────────────────────────

async function handlePing(req, res) {
  const p      = new URL(req.url, 'https://localhost').searchParams
  const ai     = p.get('ai') || 'gemini'
  const apiKey = p.get('key')
  if (!apiKey) {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
    res.end(JSON.stringify({ error: 'key param required' }))
    return
  }
  const model = MODELS.fast[ai] || MODELS.fast.gemini
  const start = Date.now()
  try {
    const text = await callAI(ai, 'Reply with the word OK.', PERSONAS[ai] || '', apiKey, model, PING_TOKENS[ai] || 500)
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
    res.end(JSON.stringify({ ok: true, ai, model, ms: Date.now() - start, response: text.slice(0, 200) }))
  } catch(e) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
    res.end(JSON.stringify({ ok: false, ai, model, ms: Date.now() - start, error: e.message }))
  }
}

function handleInfo(res) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
  res.end(JSON.stringify({
    name: 'The Gate', version: '1.0.0',
    endpoints: {
      expand: 'POST /api/expand — { idea, depth?, keys: { claude?, gpt?, gemini?, grok? } }',
      stream: 'GET  /api/expand/stream?idea=&depth=&claude_key=&gpt_key=&gemini_key=&grok_key=',
      ideas:  'GET  /api/ideas',
      idea:   'GET  /api/ideas/:id',
      info:   'GET  /api/info'
    },
    models: MODELS,
    tokenLimits: TOKEN_LIMITS
  }, null, 2))
}

async function handleExpand(req, res) {
  let body = ''
  req.on('data', c => body += c)
  await new Promise(r => req.on('end', r))
  res.setHeader('Access-Control-Allow-Origin', '*')
  try {
    const { idea, depth = 'full', mode = 'fresh', parentId = null, seed = null, seedSource = null, keys = {} } = JSON.parse(body)
    if (!idea && !seed) { res.writeHead(400); res.end(JSON.stringify({ error: 'idea or seed required' })); return }
    const result = await expandIdea({ idea: idea || seed, depth, mode, parentId, seed, seedSource, keys })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result))
  } catch(e) {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: e.message }))
  }
}

async function handleExpandStream(req, res) {
  const url        = new URL(req.url, 'https://localhost')
  const idea       = url.searchParams.get('idea')
  const depth      = url.searchParams.get('depth') || 'full'
  const mode       = url.searchParams.get('mode') || 'fresh'
  const parentId   = url.searchParams.get('parentId') || null
  const seed       = url.searchParams.get('seed') || null
  const seedSource = url.searchParams.get('seedSource') || null
  const grounded   = url.searchParams.get('grounded') === '1'
  const keys       = {}
  for (const ai of ['claude', 'gpt', 'gemini', 'grok']) {
    const k = url.searchParams.get(ai + '_key')
    if (k) keys[ai] = k
  }
  if (!idea && !seed) { res.writeHead(400); res.end('idea or seed param required'); return }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  })

  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  try {
    await expandIdea({ idea: idea || seed, depth, mode, parentId, seed, seedSource, grounded, keys, onProgress: send })
  } catch(e) {
    send('error', { error: e.message })
  }
  res.end()
}

function handleIdeas(res) {
  const ideas = fs.readdirSync(IDEAS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(IDEAS_DIR, f)))
        return { id: d.id, idea: d.idea, mode: d.mode || 'fresh', parentId: d.parentId || null, consensus: d.consensus, confidence: d.confidence, timestamp: d.timestamp }
      } catch { return null }
    })
    .filter(Boolean)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))

  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
  res.end(JSON.stringify(ideas))
}

function handleIdea(id, res) {
  const fp = path.join(IDEAS_DIR, id + '.json')
  if (!fs.existsSync(fp)) { res.writeHead(404); res.end(JSON.stringify({ error: 'Not found' })); return }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
  res.end(fs.readFileSync(fp))
}

function handleAddNote(req, res) {
  const id = req.url.replace('/api/ideas/', '').replace('/notes', '')
  const fp = path.join(IDEAS_DIR, id + '.json')
  if (!fs.existsSync(fp)) { res.writeHead(404); res.end(JSON.stringify({ error: 'Not found' })); return }
  let body = ''
  req.on('data', d => body += d)
  req.on('end', () => {
    try {
      const { text } = JSON.parse(body)
      if (!text || !text.trim()) { res.writeHead(400); res.end(JSON.stringify({ error: 'text required' })); return }
      const data = JSON.parse(fs.readFileSync(fp))
      if (!data.notes) data.notes = []
      const note = { text: text.trim(), timestamp: new Date().toISOString() }
      data.notes.push(note)
      fs.writeFileSync(fp, JSON.stringify(data, null, 2))
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify(note))
    } catch(e) {
      res.writeHead(500); res.end(JSON.stringify({ error: e.message }))
    }
  })
}

function handleRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

  if (req.url === '/api/info')                          return handleInfo(res)
  if (req.url === '/api/expand' && req.method === 'POST') return handleExpand(req, res)
  if (req.url.startsWith('/api/expand/stream'))          return handleExpandStream(req, res)
  if (req.url === '/api/ideas')                          return handleIdeas(res)
  if (req.url.startsWith('/api/ideas/') && req.method === 'POST' && req.url.includes('/notes'))
    return handleAddNote(req, res)
  if (req.url.startsWith('/api/ideas/'))                 return handleIdea(req.url.slice('/api/ideas/'.length), res)
  if (req.url.startsWith('/api/ping'))                   return handlePing(req, res)

  if (req.url === '/' || req.url === '/index.html') {
    const fp = path.join(__dirname, 'index.html')
    if (fs.existsSync(fp)) {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(fs.readFileSync(fp))
      return
    }
  }

  res.writeHead(404)
  res.end(JSON.stringify({ error: 'Not found' }))
}

// ── Start — HTTPS if local certs present, otherwise HTTP ─────────────────────
const certPath = path.join(__dirname, 'localhost-cert.pem')
const keyPath  = path.join(__dirname, 'localhost-key.pem')

if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  https.createServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, handleRequest)
    .listen(PORT, () => {
      console.log('\n  THE GATE — HTTPS server running')
      console.log('  https://localhost:' + PORT + '\n')
    })
} else {
  http.createServer(handleRequest).listen(PORT, () => {
    console.log('\n  THE GATE — HTTP server running')
    console.log('  http://localhost:' + PORT)
    console.log('  (place localhost-cert.pem + localhost-key.pem here for HTTPS)\n')
  })
}
