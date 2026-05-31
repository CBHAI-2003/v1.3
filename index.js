const crypto = require('crypto');

// ─── Config ────────────────────────────────────────────────
// Set these env vars in Vercel:
//   DEEPSEEK_API_KEY = sk-xxx
//   ADMIN_KEY = your-admin-password
const UPS = {
  deepseek: {
    url: 'https://api.deepseek.com/v1/chat/completions',
    key: process.env.DEEPSEEK_API_KEY || '',
    model: 'deepseek-chat',
  },
};

// ─── In-memory DB ──────────────────────────────────────────
const DB = { users: [], tokens: [] };

function genKey() { return 'sk-' + crypto.randomBytes(24).toString('hex'); }
function genCode() { return 'CHINA-' + crypto.randomBytes(4).toString('hex').toUpperCase(); }
function calcCost(p, c) {
  return Math.ceil((p / 1000) * 0.02 + (c / 1000) * 0.02);
}
function hdr(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-admin-key');
}

module.exports = async (req, res) => {
  hdr(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;

  const auth = () => {
    const a = req.headers.authorization;
    return a ? DB.users.find(u => u.api_key === a.replace('Bearer ', '')) : null;
  };

  try {
    // GET /
    if (p === '/' && m === 'GET') {
      return res.json({
        name: 'China AI API Gateway',
        models: Object.keys(UPS).filter(k => UPS[k].key).length,
        endpoints: {
          'GET /': 'this page',
          'GET /models': 'list models',
          'POST /register': 'get API key (body: {"email"})',
          'GET /balance': 'check balance (header: Authorization)',
          'POST /redeem': 'redeem code (body: {"code"})',
          'POST /v1/chat/completions': 'call AI (body: {"model":"deepseek","messages":[]})',
        },
      });
    }

    // GET /models
    if ((p === '/models' || p === '/api/models') && m === 'GET') {
      return res.json({ models: Object.keys(UPS).filter(k => UPS[k].key).map(k => ({ id: k, model: UPS[k].model })) });
    }

    // POST /register
    if ((p === '/register' || p === '/api/register' || p === '/api/key') && m === 'POST') {
      const key = genKey();
      DB.users.push({ id: crypto.randomUUID(), api_key: key, balance: 1000, spent: 0, email: req.body?.email || null });
      return res.json({ api_key: key, balance: 1000, message: '$10 free credit included' });
    }

    // GET /balance
    if ((p === '/balance' || p === '/api/balance') && m === 'GET') {
      const u = auth();
      if (!u) return res.status(401).json({ error: 'Invalid API key' });
      return res.json({ balance: u.balance, spent: u.spent });
    }

    // POST /redeem
    if ((p === '/redeem' || p === '/api/redeem') && m === 'POST') {
      const u = auth();
      if (!u) return res.status(401).json({ error: 'Invalid API key' });
      const t = DB.tokens.find(x => x.code === req.body?.code && !x.used);
      if (!t) return res.status(400).json({ error: 'Invalid code' });
      t.used = true;
      u.balance += t.value;
      return res.json({ ok: true, added: t.value, balance: u.balance });
    }

    // POST /generate-codes
    if ((p === '/generate-codes' || p === '/api/generate-codes') && m === 'POST') {
      if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return res.status(401).json({ error: 'Unauthorized' });
      const n = req.body?.count || 1;
      const v = req.body?.value || 1000;
      const codes = [];
      for (let i = 0; i < n; i++) {
        const c = genCode();
        DB.tokens.push({ id: crypto.randomUUID(), value: v, code: c, used: false });
        codes.push({ code: c, value: v });
      }
      return res.json({ count: n, codes });
    }

    // POST /v1/chat/completions
    if ((p === '/v1/chat/completions' || p === '/api/chat/completions' || p === '/chat') && m === 'POST') {
      const u = auth();
      if (!u) return res.status(401).json({ error: 'Invalid API key' });

      const model = req.body?.model || 'deepseek';
      const msgs = req.body?.messages;
      if (!msgs) return res.status(400).json({ error: 'messages required' });

      // 支持 deepseek 或带前缀的 deepseek-xxx
      const up = Object.keys(UPS).find(k => model.startsWith(k));
      if (!up || !UPS[up].key) return res.status(400).json({ error: 'Model not available' });

      const pt = Math.ceil(msgs.map(x => x.content || '').join(' ').length / 4);
      const est = calcCost(pt, 0);
      if (u.balance < est) return res.status(402).json({ error: 'Insufficient balance', balance: u.balance, need: est });

      const r = await fetch(UPS[up].url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${UPS[up].key}` },
        body: JSON.stringify({ model: UPS[up].model, messages: msgs }),
      });
      const d = await r.json();

      if (!r.ok) return res.status(r.status).json(d);

      const ct = d.usage?.completion_tokens || 0;
      const cost = calcCost(pt, ct);
      u.balance -= cost;
      u.spent += cost;
      d._balance = { remaining: u.balance, spent: u.spent };
      return res.json(d);
    }

    // POST /webhook
    if (p.includes('webhook') && m === 'POST') {
      const total = req.body?.data?.attributes?.total || 0;
      const amt = Math.max(Math.round(total * 100), 1000);
      const code = genCode();
      DB.tokens.push({ id: crypto.randomUUID(), value: amt, code, used: false });
      const email = req.body?.data?.attributes?.user_email;
      if (email) {
        const u = DB.users.find(x => x.email === email);
        if (u) { u.balance += amt; DB.tokens.find(x => x.code === code).used = true; }
      }
      return res.json({ ok: true });
    }

    return res.status(404).json({ error: `Not found: ${p}` });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
