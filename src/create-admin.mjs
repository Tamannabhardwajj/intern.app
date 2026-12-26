import { openDb, hash } from './app.mjs';
const { ADMIN_EMAIL: email, ADMIN_PASSWORD: pw, DB_FILE } = process.env;
if (!email || !pw || pw.length < 12) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ characters)');
openDb(DB_FILE || 'careernest.db').prepare("INSERT INTO users(email,name,password,role) VALUES(?,'Admin',?,'ADMIN')").run(email.toLowerCase(), hash(pw));
console.log('Admin created');
