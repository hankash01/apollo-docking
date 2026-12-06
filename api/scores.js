// Arcade leaderboard for Apollo Docking.
// Storage: Upstash Redis via its REST API. Vercel's Upstash integration sets
// KV_REST_API_URL / KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / _TOKEN).
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const MISSIONS = ['tde', 'lor', 'g8'];
const LEVELS = ['cadet', 'flight', 'collins'];
const MAX_SCORE = { tde: 1000, lor: 1000, g8: 1600 };
const KEEP = 100;          // entries kept per board
const RATE_LIMIT = 10;     // submissions per IP per minute

async function redis(commands) {
  const r = await fetch(`${URL_}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const out = await r.json();
  return out.map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

function parseBoard(b) {
  const [m, l] = String(b || '').split('-');
  return MISSIONS.includes(m) && LEVELS.includes(l) ? { m, l, key: `lb:${m}-${l}` } : null;
}

async function top(key) {
  const [raw] = await redis([['ZREVRANGE', key, 0, 9, 'WITHSCORES']]);
  const rows = [];
  for (let i = 0; i < raw.length; i += 2) {
    let e;
    try { e = JSON.parse(raw[i]); } catch { continue; }
    rows.push({ name: String(e.n).slice(0, 12), score: Number(raw[i + 1]), at: e.t });
  }
  return rows;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(503).json({ error: 'Leaderboard storage is not connected yet.' });
  try {
    if (req.method === 'GET') {
      const b = parseBoard(req.query.board);
      if (!b) return res.status(400).json({ error: 'Unknown board.' });
      return res.status(200).json({ board: req.query.board, top: await top(b.key) });
    }
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const b = parseBoard(body.board);
      const name = String(body.name || '').trim().replace(/\s+/g, ' ');
      const score = Number(body.score);
      if (!b) return res.status(400).json({ error: 'Unknown board.' });
      if (!/^[A-Za-z0-9 _.-]{1,12}$/.test(name)) return res.status(400).json({ error: 'Name must be 1–12 letters, digits, spaces, _ . or -.' });
      if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE[b.m]) return res.status(400).json({ error: 'Score out of range.' });
      const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
      const [n] = await redis([['INCR', `rl:${ip}`], ['EXPIRE', `rl:${ip}`, 60, 'NX']]);
      if (n > RATE_LIMIT) return res.status(429).json({ error: 'Too many submissions. Try again in a minute.' });
      const member = JSON.stringify({ n: name, t: Date.now(), r: Math.random().toString(36).slice(2, 8) });
      const [, , rank] = await redis([
        ['ZADD', b.key, score, member],
        ['ZREMRANGEBYRANK', b.key, 0, -(KEEP + 1)],
        ['ZREVRANK', b.key, member],
      ]);
      return res.status(200).json({ rank: rank === null ? null : rank + 1, top: await top(b.key) });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (e) {
    return res.status(500).json({ error: 'Leaderboard is unavailable right now.' });
  }
};
