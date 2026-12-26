import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, createServer, hash } from '../src/app.mjs';

test('roles, approval, search, application and ownership', async () => {
  const db = openDb(':memory:');
  const server = createServer(db).listen(0);
  const call = async (method, path, body, cookie = '') => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { s: r.status, d: await r.json(), c: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const password = 'test-only-password';
  const join = async (email, role) => {
    assert.equal((await call('POST', '/register', { email, role, name: 'Test', password })).s, 201);
    return (await call('POST', '/login', { email, password })).c;
  };
  try {
    assert.equal((await call('POST', '/register', { email: 'x@t.in', role: 'ADMIN', name: 'No', password })).s, 400);
    db.prepare("INSERT INTO users(email,name,password,role) VALUES('a@t.in','Admin',?,'ADMIN')").run(hash(password));
    const admin = (await call('POST', '/login', { email: 'a@t.in', password })).c;
    const emp = await join('e@t.in', 'EMPLOYER'), other = await join('o@t.in', 'EMPLOYER'), stu = await join('s@t.in', 'STUDENT');
    const job = { title: 'Test intern', description: 'Test listing', degree: 'BBA', location: 'Delhi', stipend: 0, months: 3, deadline: '2099-01-01' };
    assert.equal((await call('POST', '/internships', job, stu)).s, 403);
    const { id } = (await call('POST', '/internships', job, emp)).d;
    assert.equal((await call('GET', '/internships')).d.length, 0);
    assert.equal((await call('PATCH', `/admin/internships/${id}`, { status: 'PUBLISHED' }, emp)).s, 403);
    assert.equal((await call('PATCH', `/admin/internships/${id}`, { status: 'PUBLISHED' }, admin)).s, 200);
    assert.equal((await call('GET', '/internships?q=Test&degree=BBA')).d.length, 1);
    assert.equal((await call('POST', `/internships/${id}/apply`, {}, stu)).s, 201);
    assert.equal((await call('POST', `/internships/${id}/apply`, {}, stu)).s, 409);
    const appId = (await call('GET', '/applications', undefined, emp)).d[0].id;
    assert.equal((await call('GET', '/applications', undefined, other)).d.length, 0);
    assert.equal((await call('PATCH', `/applications/${appId}`, { status: 'SHORTLISTED' }, other)).s, 404);
    assert.equal((await call('PATCH', `/applications/${appId}`, { status: 'SHORTLISTED' }, emp)).s, 200);
    assert.equal((await call('GET', '/applications', undefined, stu)).d[0].status, 'SHORTLISTED');
    await call('POST', '/logout', {}, stu);
    assert.equal((await call('GET', '/applications', undefined, stu)).s, 401);
  } finally { server.close(); db.close(); }
});
