import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const sha = v => createHash('sha256').update(v).digest('hex');
export const hash = (p, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(p, salt, 64).toString('hex')}`;
const verify = (p, stored) => {
  const [salt, digest] = stored.split(':');
  const candidate = Buffer.from(scryptSync(p, salt, 64).toString('hex'));
  const expected = Buffer.from(digest);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
};

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN('STUDENT','EMPLOYER','ADMIN')));
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS internships(id INTEGER PRIMARY KEY, employer_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL,
    description TEXT NOT NULL, degree TEXT NOT NULL, location TEXT NOT NULL, stipend INTEGER NOT NULL, months INTEGER NOT NULL,
    deadline TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING');
  CREATE TABLE IF NOT EXISTS applications(id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL REFERENCES users(id),
    internship_id INTEGER NOT NULL REFERENCES internships(id), status TEXT NOT NULL DEFAULT 'SUBMITTED', UNIQUE(student_id,internship_id));
  CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY, admin_id INTEGER NOT NULL, action TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP);`);
  return db;
}

class Fail extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const text = (v, min = 2, max = 2000) => { if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw new Fail(400, 'Invalid text field'); return v.trim(); };
const int = (v, min, max) => { if (!Number.isInteger(v) || v < min || v > max) throw new Fail(400, 'Invalid number field'); return v; };

export function createServer(db) {
  const tries = new Map();
  const routes = [];
  const on = (method, path, role, fn) => routes.push({ method, re: new RegExp(`^${path}$`), role, fn });
  const today = () => new Date().toISOString().slice(0, 10);

  on('POST', '/api/register', null, ({ body }) => {
    if (!['STUDENT', 'EMPLOYER'].includes(body.role)) throw new Fail(400, 'Role must be STUDENT or EMPLOYER');
    const email = text(body.email, 5, 200).toLowerCase();
    if (!/^\\S+@\\S+\\.\\S+$/.test(email)) throw new Fail(400, 'Invalid email');
    const password = text(body.password, 12, 200);
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw new Fail(409, 'Email already registered');
    db.prepare('INSERT INTO users(email,name,password,role) VALUES(?,?,?,?)').run(email, text(body.name), hash(password), body.role);
    return [201, { ok: true }];
  });
  on('POST', '/api/login', null, ({ body, res, ip }) => {
    const t = tries.get(ip) ?? { n: 0, until: Date.now() + 900000 };
    if (Date.now() > t.until) { t.n = 0; t.until = Date.now() + 900000; }
    if (++t.n > 10) throw new Fail(429, 'Too many attempts. Try again later');
    tries.set(ip, t);
    const email = String(body.email ?? '').toLowerCase();
    const password = String(body.password ?? '');
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!u || !verify(password, u.password)) throw new Fail(401, 'Wrong email or password');
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(token), u.id, Date.now() + 86400000);
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
    return [200, { id: u.id, name: u.name, role: u.role }];
  });
  on('POST', '/api/logout', 'ANY', ({ token, res }) => {
    if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(sha(token));
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return [200, { ok: true }];
  });

  on('GET', '/api/internships', null, ({ query }) => {
    const q = `%${query.get('q') ?? ''}%`, degree = query.get('degree') ?? '';
    const page = Math.max(1, Number.parseInt(query.get('page')) || 1);
    return [200, db.prepare(`SELECT i.*, u.name AS organisation FROM internships i JOIN users u ON u.id=i.employer_id
      WHERE status='PUBLISHED' AND deadline>=? AND (title LIKE ? OR u.name LIKE ?) AND (?='' OR degree=?)
      ORDER BY i.id DESC LIMIT 20 OFFSET ?`).all(today(), q, q, degree, degree, (page - 1) * 20)];
  });
  on('POST', '/api/internships', 'EMPLOYER', ({ body: b, user }) => {
    if (typeof b.deadline !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(b.deadline) || b.deadline < today()) throw new Fail(400, 'Invalid deadline');
    const r = db.prepare('INSERT INTO internships(employer_id,title,description,degree,location,stipend,months,deadline) VALUES(?,?,?,?,?,?,?,?)')
      .run(user.id, text(b.title), text(b.description), text(b.degree), text(b.location), int(b.stipend, 0, 1000000), int(b.months, 1, 24), b.deadline);
    return [201, { id: Number(r.lastInsertRowid), status: 'PENDING' }];
  });
  on('PATCH', '/api/admin/internships/(\\d+)', 'ADMIN', ({ id, body, user }) => {
    if (!['PUBLISHED', 'REJECTED'].includes(body.status)) throw new Fail(400, 'Invalid status');
    db.exec('BEGIN');
    try {
      if (!db.prepare('UPDATE internships SET status=? WHERE id=?').run(body.status, id).changes) throw new Fail(404, 'Not found');
      db.prepare('INSERT INTO audit_logs(admin_id,action) VALUES(?,?)').run(user.id, `internship ${id} ${body.status}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return [200, { ok: true }];
  });
  on('POST', '/api/internships/(\\d+)/apply', 'STUDENT', ({ id, user }) => {
    if (!db.prepare("SELECT 1 FROM internships WHERE id=? AND status='PUBLISHED' AND deadline>=?").get(id, today())) throw new Fail(404, 'Not open');
    if (db.prepare('SELECT 1 FROM applications WHERE student_id=? AND internship_id=?').get(user.id, id)) throw new Fail(409, 'Already applied');
    db.prepare('INSERT INTO applications(student_id,internship_id) VALUES(?,?)').run(user.id, id);
    return [201, { ok: true }];
  });
  on('GET', '/api/applications', 'ANY', ({ user }) => {
    const column = { STUDENT: 'a.student_id', EMPLOYER: 'i.employer_id' }[user.role];
    if (!column) throw new Fail(403, 'Forbidden');
    return [200, db.prepare(`SELECT a.id, a.status, i.title, s.name AS student FROM applications a
      JOIN internships i ON i.id=a.internship_id JOIN users s ON s.id=a.student_id WHERE ${column}=?`).all(user.id)];
  });
  on('PATCH', '/api/applications/(\\d+)', 'EMPLOYER', ({ id, body, user }) => {
    if (!['UNDER_REVIEW', 'SHORTLISTED', 'REJECTED'].includes(body.status)) throw new Fail(400, 'Invalid status');
    const r = db.prepare('UPDATE applications SET status=? WHERE id=? AND internship_id IN (SELECT id FROM internships WHERE employer_id=?)').run(body.status, id, user.id);
    if (!r.changes) throw new Fail(404, 'Not found');
    return [200, { ok: true }];
  });

  return http.createServer(async (req, res) => {
    const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = routes.find(r => r.method === req.method && r.re.test(url.pathname));
      if (!route) throw new Fail(404, 'Not found');
      const token = /(?:^|; )sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
      const user = token && db.prepare('SELECT u.id,u.role,u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?').get(sha(token), Date.now());
      if (route.role && !user) throw new Fail(401, 'Sign in first');
      if (route.role && route.role !== 'ANY' && route.role !== user.role) throw new Fail(403, 'Forbidden');
      let body = {};
      if (req.method !== 'GET') {
        if (!req.headers['content-type']?.startsWith('application/json')) throw new Fail(415, 'Send JSON');
        let raw = '';
        for await (const chunk of req) { raw += chunk; if (raw.length > 20000) throw new Fail(413, 'Too large'); }
        try { body = JSON.parse(raw || '{}') ?? {}; } catch { throw new Fail(400, 'Bad JSON'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Fail(400, 'JSON body must be an object');
      }
      send(...route.fn({ body, user, token, res, query: url.searchParams, id: Number(route.re.exec(url.pathname)[1]), ip: req.socket.remoteAddress }));
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      send(e.code && e instanceof Fail ? e.code : 500, { error: e instanceof Fail ? e.message : 'Server error' });
    }
  });
}
