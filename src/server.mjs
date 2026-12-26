import { openDb, createServer } from './app.mjs';
const port = process.env.PORT || 4000;
createServer(openDb(process.env.DB_FILE || 'careernest.db')).listen(port, () => console.log(`API on http://localhost:${port}`));
