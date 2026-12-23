// Show Your Flirting Skill — anonymous 1-to-1 text chat.
// No accounts, no profiles, no chat storage. Everything lives in memory
// and disappears when people leave.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, 'public', 'index.html');

const clients = new Map(); // id -> client
const queue = []; // ids waiting for a match, in arrival order
const noRematch = new Map();
let totalVisits = 0, totalChats = 0; // since server start
const since = new Date().toISOString(); // "idA|idB" -> expiry timestamp

const STARTERS = [
  'Challenge: make them laugh with your very first line!',
  'Challenge: start the chat without saying "hi"!',
  'Challenge: make yourself interesting in one line!',
  'Start with a question: what was the funniest thing today?',
  'Challenge: guess their favourite food!',
  'Challenge: describe yourself in three words!',
];

const ALLOWED_REACTIONS = ['❤️', '😂', '🔥', '😍', '👏'];
const ALLOWED_MSG_REACTS = ['❤️','😂','😍','😮','😢','👍','🔥'];
function validMid(mid) { return typeof mid === 'string' && /^[a-z0-9]{4,24}$/i.test(mid) ? mid : null; }

function id() { return crypto.randomBytes(12).toString('hex'); }

function send(client, event, data) {
  if (!client || !client.res || client.res.writableEnded) return;
  client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function stats() {
  let chatting = 0;
  for (const c of clients.values()) if (c.partnerId) chatting++;
  return { online: clients.size, waiting: queue.length, chatting, totalVisits, totalChats, since };
}

function broadcastStats() {
  const s = stats();
  for (const c of clients.values()) send(c, 'stats', s);
}

function pairKey(a, b) { return [a, b].sort().join('|'); }
const AVATARS = ['🦊','🐼','😎','🔥','💘','🌙','⭐','🦁','🐸','🤖','🫣','🥰','🫶','😍','😘','🤩','🥳','😇','🤭','💋','❤️‍🔥','1faf6','1f60d','1f970','1f618','1f929','1f973','1f607','1f92d','1fae3','1f60e','1f48b','2764-fe0f-200d-1f525'];
const LEVELS = ['Beginner','Rising','Pro','Expert','Legend'];
function pub(c){ return { name: c.name || 'Stranger', avatar: c.gender === 'boy' ? 'boy' : 'girl', level: c.level || 'Beginner', gender: c.gender, rating: c.rating || 0, ratings: c.ratings || 0 }; }

function canPair(a, b) {
  if (a.id === b.id) return false;
  if (a.room || b.room) { if (!a.room || a.room !== b.room) return false; }
  else if (a.gender === b.gender) return false; // boy <-> girl only
  const exp = noRematch.get(pairKey(a.id, b.id));
  if (exp && exp > Date.now()) {
    // Short cooldowns (Next/leave, 60s) only prefer a different partner:
    // if both have already waited 10s+ with nobody else available, let
    // them rematch instead of searching forever. Long blocks (report/
    // block, hours) are never overridden.
    const shortCooldown = exp - Date.now() <= 60000;
    const bothWaited = Date.now() - (a.waitingSince || 0) > 10000 &&
                       Date.now() - (b.waitingSince || 0) > 10000;
    if (!(shortCooldown && bothWaited)) return false;
  }
  return true;
}

function commonInterests(a, b) {
  return a.interests.filter(i => b.interests.includes(i));
}

function tryMatch() {
  // Prefer a pair sharing an interest; otherwise pair people who have
  // waited 8+ seconds so nobody waits forever for a perfect match.
  let changed = true;
  while (changed && queue.length >= 2) {
    changed = false;
    outer:
    for (let i = 0; i < queue.length; i++) {
      const a = clients.get(queue[i]);
      if (!a) continue;
      for (let j = i + 1; j < queue.length; j++) {
        const b = clients.get(queue[j]);
        if (!b || !canPair(a, b)) continue;
        const shared = commonInterests(a, b);
        // match them
        queue.splice(j, 1); queue.splice(i, 1);
        a.partnerId = b.id; b.partnerId = a.id; a.strikes = 0; b.strikes = 0; a.knownTap = b.knownTap = false;
        a.lastPartnerId = b.id; b.lastPartnerId = a.id;
        a.chatStartedAt = b.chatStartedAt = Date.now();
        const starter = STARTERS[Math.floor(Math.random() * STARTERS.length)];
        totalChats++;
        send(a, 'matched', { common: shared, starter, partner: pub(b) });
        send(b, 'matched', { common: shared, starter, partner: pub(a) });
        changed = true;
        break outer;
      }
    }
  }
  broadcastStats();
}

function enqueue(client) {
  client.partnerId = null;
  client.waitingSince = Date.now();
  if (!queue.includes(client.id)) queue.push(client.id);
  send(client, 'waiting', stats());
  tryMatch();
}

function leaveChat(client, reason) {
  const partner = client.partnerId ? clients.get(client.partnerId) : null;
  if (partner) {
    noRematch.set(pairKey(client.id, partner.id), Date.now() + 60000);
    partner.partnerId = null;
    send(partner, 'partner_left', { reason: reason || 'left' });
  }
  client.partnerId = null;
  const qi = queue.indexOf(client.id);
  if (qi >= 0) queue.splice(qi, 1);
  broadcastStats();
  return partner;
}

function removeClient(client) {
  leaveChat(client, 'disconnected');
  clients.delete(client.id);
  broadcastStats();
}

// Safety: block personal contact info from being exchanged.
// Contact-sharing + harassment/sexual words, incl. short forms (fb, wp, num)
// and spaced/dotted evasions (f b, f.b, whats app).
const CONTACT_WORDS = [
  // contact / social, full + short forms
  'facebook','fb','instagram','insta','ig','whatsapp','wp','messenger','telegram','tg',
  'imo','snapchat','snap','tiktok','discord','viber','skype','signal','wechat','lineid',
  'number','num','nmbr','phone','phn','mobile','mob','contact','callme','inboxme','dmme',
  'gmail','yahoo','hotmail','outlook','email','mailid','address','location','basakoi','thako',
];
const SEXUAL_WORDS = [
  'sex','porn','nude','nudes','naked','horny','fuck','fucking','dick','pussy','boobs','tits',
  'blowjob','handjob','masturbate','rape','bitch','slut','whore','hooker','prostitute',
  'sendpic','sendphoto','videocall','voicecall','meetme','hotel','roomnumber',
  // sexual / harassment, Banglish + Bangla
  'choda','chudi','chod','magi','khanki','randi','beshya','baler','kuttar','harami',
  'নগ্ন','যৌন','ধর্ষণ','মাগি','খানকি','বেশ্যা','রেন্ডি',
];
function wordHit(text, list) {
  const flat = text.toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]/g, '');
  const words = text.toLowerCase().split(/[^a-z0-9\u0980-\u09FF]+/).filter(Boolean);
  for (const w of list) {
    if (w.length <= 3) { if (words.includes(w)) return true; if (['fb','wp','tg'].includes(w) && flat.includes(w)) return true; }
    else if (flat.includes(w)) return true;
  }
  return false;
}
// returns 'sexual', 'contact', or null
function checkMessage(text) {
  if (wordHit(text, SEXUAL_WORDS)) return 'sexual';
  const t = text.replace(/[\s\-()]/g, '');
  if (/(?:\+?880|0)1[3-9]\d{8}/.test(t)) return 'contact';
  if (/\b\d{7,}\b/.test(t)) return 'contact';
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) return 'contact';
  if (/(https?:\/\/|www\.|\.(com|bd|net|org|xyz|online|io|me)\b)/i.test(text)) return 'contact';
  if (wordHit(text, CONTACT_WORDS)) return 'contact';
  return null;
}
function containsPersonalInfo(text) { return !!checkMessage(text); }

function readBody(req, limit = 10000) {
  return new Promise(resolve => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { totalVisits++;
    fs.readFile(INDEX, (err, data) => {
      if (err) { res.writeHead(500); return res.end('error'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(data);
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/ads.txt') {
    fs.readFile(path.join(__dirname, 'public', 'ads.txt'), (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      res.end(data);
    });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, ...stats() });
  if (req.method === 'GET' && url.pathname === '/api/stats') return json(res, 200, stats());

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const client = clients.get(url.searchParams.get('id') || '');
    if (!client) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    client.res = res;
    clearTimeout(client.disconnectTimer);
    client.lastSeen = Date.now();
    send(client, 'stats', stats());
    if (client.partnerId) { const p = clients.get(client.partnerId); send(client, 'matched', { common: [], starter: STARTERS[0], resumed: true, partner: p ? pub(p) : undefined }); }
    else if (queue.includes(client.id)) send(client, 'waiting', stats());
    const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 25000);
    req.on('close', () => {
      clearInterval(ping);
      // Mark this stream gone (res.writableEnded stays false on a
      // dropped connection, so checking it left dead clients paired
      // forever and their partner stuck in a dead chat).
      if (client.res === res) client.res = null;
      // Small grace period for refresh / network blips. If they
      // reconnect, client.res is set again and this does nothing.
      clearTimeout(client.disconnectTimer);
      client.disconnectTimer = setTimeout(() => {
        if (clients.get(client.id) === client && !client.res) removeClient(client);
      }, 6000);
    });
    return;
  }

  if (req.method !== 'POST') { res.writeHead(404); return res.end(); }
  const body = await readBody(req, (url.pathname === '/api/image' || url.pathname === '/api/voice') ? 4600000 : 10000);

  if (url.pathname === '/api/join') {
    if (body.adult !== true) return json(res, 400, { error: 'adult_required' });
    if (body.gender !== 'boy' && body.gender !== 'girl') return json(res, 400, { error: 'gender_required' });
    const interests = Array.isArray(body.interests)
      ? body.interests.filter(i => typeof i === 'string').slice(0, 6).map(i => i.slice(0, 30))
      : [];
    const name = String(body.name || '').replace(/[<>&"']/g, '').trim().slice(0, 16);
    const client = {
      id: id(), res: null, partnerId: null, lastPartnerId: null,
      interests, gender: body.gender, waitingSince: Date.now(), lastSeen: Date.now(),
      msgTimes: [], reports: 0,
      name,
      avatar: body.gender === 'boy' ? 'boy' : 'girl',
      level: LEVELS.includes(body.level) ? body.level : 'Beginner',
      room: typeof body.room === 'string' ? body.room.toUpperCase().replace(/[^A-Z0-9-]/g,'').slice(0,20) : '',
      rating: Math.max(0, Math.min(5, parseFloat(body.rating) || 0)),
      ratings: Math.max(0, Math.min(100000, parseInt(body.ratings, 10) || 0)),
    };
    clients.set(client.id, client);
    // Client connects to /api/events next; queue after a tick so the
    // 'matched'/'waiting' event is not missed.
    setTimeout(() => { if (clients.has(client.id) && !client.partnerId) enqueue(client); }, 350);
    broadcastStats();
    return json(res, 200, { id: client.id, ...stats() });
  }

  const client = clients.get(body.id || '');
  if (!client) return json(res, 404, { error: 'not_found' });
  client.lastSeen = Date.now();

  if (url.pathname === '/api/message') {
    const text = String(body.text || '').trim().slice(0, 500);
    if (!text) return json(res, 400, { error: 'empty' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    const now = Date.now();
    client.msgTimes = client.msgTimes.filter(t => now - t < 10000);
    if (client.msgTimes.length >= 25) return json(res, 429, { error: 'too_fast' });
    client.msgTimes.push(now);
    const reply = typeof body.reply === 'string' ? body.reply.trim().slice(0, 90) : '';
    send(partner, 'message', { text, mid: validMid(body.mid) || 'm' + id().slice(0, 12), at: now,
      reply });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/seen') {
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (partner && validMid(body.mid)) send(partner, 'seen', { mid: body.mid });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/typing') {
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (partner) send(partner, 'typing', {});
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/react') {
    if (!ALLOWED_REACTIONS.includes(body.emoji)) return json(res, 400, { error: 'bad_reaction' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    send(partner, 'reaction', { emoji: body.emoji });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/image') {
    // Keyboard GIFs/stickers: forwarded as-is, never stored
    if (typeof body.data !== 'string' ||
        !/^data:image\/(gif|png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.data) ||
        body.data.length > 4400000) return json(res, 400, { error: 'bad_image' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    const now = Date.now();
    client.msgTimes = client.msgTimes.filter(t2 => now - t2 < 10000);
    if (client.msgTimes.length >= 25) return json(res, 429, { error: 'too_fast' });
    client.msgTimes.push(now);
    send(partner, 'image', { data: body.data, mid: validMid(body.mid) || 'm' + id().slice(0, 12) });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/gif') {
    if (typeof body.url !== 'string' ||
        !/^https:\/\/media\.giphy\.com\/media\/[A-Za-z0-9]+\/200w\.gif$/.test(body.url))
      return json(res, 400, { error: 'bad_gif' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    send(partner, 'image', { data: body.url, mid: validMid(body.mid) || 'm' + id().slice(0, 12) });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/msgreact') {
    const mid = validMid(body.mid);
    if (!mid) return json(res, 400, { error: 'bad_mid' });
    if (body.emoji !== null && !ALLOWED_MSG_REACTS.includes(body.emoji)) return json(res, 400, { error: 'bad_emoji' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    send(partner, 'msgreact', { mid, emoji: body.emoji });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/known') {
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    client.knownTap = true;
    send(partner, 'known_tap', {});
    if (partner.knownTap) { send(client, 'known_both', {}); send(partner, 'known_both', {}); }
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/secret') {
    const text = String(body.text || '').trim().slice(0, 120);
    if (!text) return json(res, 400, { error: 'empty' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    send(partner, 'secret', { text });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/voice') {
    if (typeof body.data !== 'string' ||
        !/^data:audio\/[a-z0-9.+-]+(?:;codecs=[a-z0-9.,+-]+)?;base64,[A-Za-z0-9+/=]+$/.test(body.data) ||
        body.data.length > 3000000) return json(res, 400, { error: 'bad_voice' });
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (!partner) return json(res, 409, { error: 'no_partner' });
    send(partner, 'voice', { data: body.data, dur: Math.max(1, Math.min(60, parseInt(body.dur,10)||1)), filter: String(body.filter||'Normal').slice(0,20), mid: validMid(body.mid) || 'm' + id().slice(0, 12) });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/block') {
    const partner = client.partnerId ? clients.get(client.partnerId) : null;
    if (partner) noRematch.set(pairKey(client.id, partner.id), Date.now() + 86400000);
    leaveChat(client, 'blocked');
    if (partner) noRematch.set(pairKey(client.id, partner.id), Date.now() + 86400000);
    clients.delete(client.id);
    broadcastStats();
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/next') {
    leaveChat(client, 'next');
    enqueue(client);
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/report') {
    if (body.stay) {
      const p2 = client.partnerId ? clients.get(client.partnerId) : null;
      if (p2) p2.reports++;
      return json(res, 200, { ok: true });
    }
    const partner = leaveChat(client, 'reported');
    if (partner) partner.reports++;
    enqueue(client);
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/rate') {
    const stars = Math.max(1, Math.min(5, parseInt(body.stars, 10) || 0));
    const target = client.lastPartnerId ? clients.get(client.lastPartnerId) : null;
    if (target && stars) {
      const prev = (client.lastRating && client.lastRating.partnerId === target.id) ? client.lastRating.stars : 0;
      client.lastRating = { partnerId: target.id, stars };
      if (stars !== prev) send(target, 'rated', { stars, prev });
    }
    return json(res, 200, { ok: true, delivered: !!target });
  }

  if (url.pathname === '/api/leave') {
    leaveChat(client, 'left');
    clients.delete(client.id);
    broadcastStats();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'not_found' });
});

// Re-check the queue so long-waiting people get matched with anyone.
setInterval(tryMatch, 2000);
// Clean stale sessions that never connected.
setInterval(() => {
  const now = Date.now();
  for (const c of [...clients.values()]) {
    if (!c.res && now - c.lastSeen > 60000) removeClient(c);
  }
  for (const [k, exp] of noRematch) if (exp < now) noRematch.delete(k);
}, 30000);

server.listen(PORT, () => console.log(`Show Your Flirting Skill running on port ${PORT}`));
