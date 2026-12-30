# Phase 1 — Backend (M1 + M2)

**Obiectiv:** API Express + Sequelize/SQLite funcțional, securizat, cu regulile critice (CON + AUD) implementate și testate.
**Echipa:** Văduva Alexandru (A), Radu Cosmin (R), Tudor Sebastian (T)

---

## 1. Setup proiect — *A*
- [x] Structură monorepo: `server/`, `client/` (gol deocamdată), `docs/`
- [x] `server/`: `npm init`, `"type": "module"`, Node LTS
- [x] Dependențe: `express`, `sequelize`, `sqlite3`, `bcryptjs`, `jsonwebtoken`, `cookie-parser`, `cors`, `helmet`, `zod` (validare), `dotenv`
- [x] Dev: `vitest`, `supertest`, `@vitest/coverage-v8`, `eslint`
- [x] Scripturi npm: `dev`, `start`, `seed`, `test`, `test:coverage`, `lint`
- [x] `.env.example` (`PORT`, `JWT_SECRET`, `DB_STORAGE`, `HOLD_TTL_SECONDS`, `CORS_ORIGIN`)
- [x] `.gitignore` (node_modules, .env, *.sqlite, coverage)
- [x] Middleware global de erori → format unic `{ error: { code, message, details } }`

Structură propusă:
```
server/
  src/
    app.js            # express app (exportat pt. teste)
    server.js         # listen
    config/           # env, db
    models/           # Sequelize models + asocieri
    routes/           # routere
    controllers/
    services/         # logică business (reservation, ticket, audit)
    middleware/       # auth, roles, validate, errors
    validators/       # scheme zod
    jobs/             # expirare rezervări
    integrations/     # simulator plată
  seed/
  tests/{unit,integration}/
```

## 2. Modelul de date — *R*
- [x] `User` (id, email UNIQUE, passwordHash, name, role: `USER|ORGANIZER|ADMIN`)
- [x] `Event` (id, organizerId FK, title, description, venue, startsAt, capacity CHECK > 0, status: `DRAFT|PUBLISHED|CANCELLED`)
- [x] `Seat` (id, eventId FK, label; UNIQUE(eventId, label)) — sau doar capacitate numerică → **ales: capacitate numerică** (`Event.seatsAvailable`), fără tabel `Seat`
- [x] `Reservation` (id, userId, eventId, seatId?, status, expiresAt, idempotencyKey UNIQUE per user) — fără `version`: se folosește UPDATE condiționat (ADR 001)
- [x] `Ticket` (id, reservationId + seq UNIQUE — o rezervare poate avea mai multe bilete, code UNIQUE, status: `VALID|CANCELLED|USED`)
- [x] `Payment` (id, reservationId UNIQUE, externalRef UNIQUE, status) — pt. integrarea externă
- [x] `AuditLog` (id, actorId, action, entityType, entityId, before JSON, after JSON, outcome, createdAt) — **append-only**
- [x] **Invariant în DB:** index unic parțial pe `Ticket(seatId) WHERE status='VALID'` și pe rezervările active per loc → la capacitate numerică, echivalentul este `CHECK (0 <= seats_available <= capacity)` + `UNIQUE(reservation_id, seq)`
- [x] Indexuri: `Reservation(status, expiresAt)`, `Event(startsAt)`, `AuditLog(entityType, entityId)`
- [x] Seed sintetic: 3 useri/rol, ~10 evenimente, locuri, câteva rezervări (`npm run seed`)

## 3. Autentificare și autorizare — *T*
- [ ] `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- [ ] Parole cu bcrypt; JWT în cookie `httpOnly`, `sameSite=lax`
- [ ] Middleware `requireAuth`, `requireRole(...roles)`
- [ ] Verificare **ownership** per obiect (un user vede doar rezervările/biletele lui; organizatorul doar evenimentele lui)
- [ ] Fără `passwordHash` în răspunsuri/loguri
- [ ] CORS restrâns la `CORS_ORIGIN`, `helmet`, rate-limit pe login (opțional)

## 4. Evenimente — *R*
- [x] `GET /api/events` — **filtrare** (dată, locație, text), **ordonare** (`sort=startsAt|title`), **paginare** (`page`, `pageSize`, răspuns cu `total`)
- [x] `GET /api/events/:id` (cu locuri disponibile)
- [x] `POST/PATCH /api/events` — ORGANIZER (doar ale lui) / ADMIN
- [x] `POST /api/events/:id/publish`, `/cancel`
- [x] Validare zod pe toate body-urile/query-urile

## 5. Rezervări și bilete (CON + STA) — *A*
Mașina de stări (centralizată în `services/reservationStateMachine.js`):
```
HELD ──confirm──▶ CONFIRMED ──cancel──▶ CANCELLED
  │                    
  ├──expire──▶ EXPIRED
  └──cancel──▶ CANCELLED
```
- [x] `POST /api/events/:id/reservations` — hold temporar (`expiresAt = now + HOLD_TTL`), header `Idempotency-Key`
- [x] `POST /api/reservations/:id/confirm` — plată simulată → emite `Ticket`
- [x] `POST /api/reservations/:id/cancel`
- [x] `GET /api/reservations/me`, `GET /api/tickets/me`, `GET /api/tickets/:id`
- [x] **Concurență:** toate operațiile în tranzacție; UPDATE condiționat (`WHERE status='HELD' AND expiresAt > now`), verificare `affectedRows`; constrângeri unice ca plasă de siguranță
- [x] SQLite: WAL mode + `busy_timeout`, tranzacții `IMMEDIATE` (documentat în ADR)
- [x] Job expirare (`setInterval`) + verificare lazy la confirmare → expirarea și confirmarea nu pot reuși amândouă
- [x] Tranziții invalide → `409 Conflict`; rezervare inexistentă/altcuiva → `404`/`403`

## 6. Audit (AUD) — *T*
- [ ] `auditService.record(tx, {...})` apelat **în aceeași tranzacție** cu modificarea
- [ ] Auditate: login, creare/publicare/anulare eveniment, hold, confirm, expire, cancel, emitere/anulare bilet, încercări refuzate
- [ ] Model fără update/delete (hook-uri Sequelize `beforeUpdate/beforeDestroy` aruncă eroare + niciun endpoint de modificare)
- [ ] `GET /api/admin/audit?entityType=&entityId=` — doar ADMIN, paginat
- [ ] `GET /api/tickets/:id/history` — reconstrucția ciclului de viață al biletului (rezervare → plată → bilet → anulare)

## 7. Integrare externă (simulator plată) — *R*
- [x] `integrations/paymentGateway.js` cu contract documentat (`charge(reservationId, amount) → { ref, status }`)
- [x] Moduri simulate configurabile: succes, eroare, timeout (pt. teste deterministe)
- [x] Timeout + tratare eroare → rezervarea rămâne `HELD` / mesaj coerent

## 8. Teste — toți
- [x] **Unit** (A): mașina de stări — tranziții valide/invalide
- [x] **Integrare** (R): auth, events CRUD, filtrare/paginare, rezervare → confirmare → bilet
- [ ] **Negative** (T): validare (400), neautentificat (401), rol greșit (403), obiect altui user (403/404)
- [x] **CON** (A): 20+ cereri concurente pe un eveniment cu capacitate mică → exact `capacity` succese, restul 409, verificat în DB
- [x] **CON** (A): expirare vs confirmare simultan → o singură tranziție câștigă
- [x] **CON**: cereri duplicate cu același `Idempotency-Key` → o singură rezervare
- [ ] **AUD** (T): istoricul complet al unui bilet; user obișnuit nu poate modifica/șterge audit
- [x] DB în memorie/fișier temporar per test suite
- [x] Raport coverage (`npm run test:coverage`) — țintă ≥70% stmt / ≥60% branch

## 9. Documentație Phase 1
- [x] `docs/requirements.md` — roluri, ≥3 fluxuri cu criterii de acceptare, invariante (R)
- [x] `docs/architecture.md` — schiță, schemă DB, listă API, mașina de stări (A)
- [x] `docs/adr/001-concurrency.md` — alternative: tranzacții vs UPDATE atomic vs lock optimist; limite SQLite (A)
- [ ] `docs/adr/002-audit.md` — alternative: tabel tranzacțional vs event log vs hook-uri; limite integritate (T)
- [ ] `docs/testing.md` — plan teste + coverage inițial (T)
- [x] `docs/capacity.md` — profil de sarcină (200 rezervări, 20 concurente) — schiță (R)
- [x] `README.md` — instalare, `.env`, seed, rulare, teste (A)

---

## Definition of Done — Phase 1
- [x] `npm install && npm run seed && npm start` pornește API-ul fără erori pe o mașină curată
- [ ] Toate endpointurile de mai sus funcționează și sunt protejate corect
- [x] `npm test` trece integral; coverage raportat
- [x] Testul CON de 20 cereri concurente trece reproductibil
- [ ] Istoricul unui bilet poate fi reconstruit din audit
- [ ] Commit-uri incrementale de la toți 3 membrii, prin PR-uri/branch-uri
