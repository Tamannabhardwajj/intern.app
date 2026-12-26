# CareerNest (backend core, not the finished product)

Node 22.13+ and SQLite, with no packages to install.

1. Extract the ZIP and open the folder in a terminal.
2. Copy `.env.example` to `.env` and set the admin email and a password of 12+ characters.
3. `node --env-file=.env src/create-admin.mjs` creates the first admin.
4. `node --env-file=.env src/server.mjs` starts the API. The database is created automatically.
5. `npm test` runs the test.
6. `prototype/careernest-prototype.html` opens in a browser. It is NOT connected to the API.

## API
POST /api/register, /api/login, /api/logout; GET and POST /api/internships; PATCH /api/admin/internships/:id;
POST /api/internships/:id/apply; GET /api/applications; PATCH /api/applications/:id. Send JSON.

## Not built
React frontend, PostgreSQL/Prisma, email verification, password reset, profiles, uploads, employer
verification, interviews, notifications, complaints, support, payments, other admin tools.

## Deploying
Do not open this to real users yet. For a private trial, run behind HTTPS with NODE_ENV=production and a persistent disk for DB_FILE.
The login limit is held in memory and uses the connecting address, so it needs rework behind a proxy.
