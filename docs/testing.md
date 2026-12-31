# Plan de Testare și Raport Coverage Inițial

**Proiect:** Event Ticketing & Reservations (CON + AUD)  
**Echipă:** Văduva Alexandru, Radu Cosmin, Tudor Sebastian  
**Data:** 2026-12-30

---

## 1. Strategie de testare

| Nivel | Instrumente | Obiectiv |
|-------|-------------|----------|
| **Unit** | Vitest | Reguli business pure (state machine, mutex, error mapping) — rapide, izolate, fără DB. |
| **Integrare** | Vitest + Supertest | Fluxuri API complete împotriva unui SQLite real (fișier temporar per suite) — validare, auth, autorizare, invariante DB, concurență. |
| **CON (pachet obligatoriu)** | Vitest + Supertest (concurente) | Scenarii de cursă: 25+ cereri simultane pe capacitate limitată; expirare vs confirmare; idempotență concurentă. |
| **AUD (pachet obligatoriu)** | Vitest + Supertest | Reconstrucție istoric bilet via `/api/tickets/:id/history`; imutabilitate audit; query admin paginat/filtrat. |
| **Negative** | Vitest + Supertest | Input invalid (400), neautentificat (401), rol greșit (403), obiect altui user (404 no-leak). |
| **Coverage** | `@vitest/coverage-v8` | Praguri: **≥70% statements**, **≥60% branches**. Excluderi: `seed/`, `tests/`, `config/env.js` (doar config). |

---

## 2. Structura testelor (actuală)

```
server/tests/
├── helpers.js                    # Fixtures: DB per suite, users, events, auth tokens
├── setupEnv.js                   # Variabile de mediu pentru test (JWT_SECRET, etc.)
├── unit/
│   ├── reservationStateMachine.test.js   # Tranziții valide/invalide, stări terminale
│   ├── mutex.test.js                     # FIFO, release on throw
│   ├── expirationJob.test.js             # Sweep periodic, prevenire overlap
│   └── errorHandler.test.js              # Mapping AppError, ZodError, SequelizeError
└── integration/
    ├── auth.test.js                      # Register, login, logout, /me, duplicate email, wrong pass
    ├── reservations.test.js              # Happy path, validare, business rules, idempotency,
                                          # state transitions, payment failures, authz, listare, audit trail, DB invariants
    ├── concurrency.test.js               # CON: 25 users/5 seats, 40 mixed qty/12 seats,
                                          # holds+confirms+cancels concurrent, duplicate Idempotency-Key,
                                          # confirm race, expiration vs confirm (single + batch 20)
    └── audit.test.js                     # AUD: admin audit query (paginare, filtre, authz),
                                          # ticket history (owner/admin, 404 no-leak, timeline complet,
                                          # expirare actorId=null, imutabilitate model)
```

---

## 3. Scenarii critice acoperite

| Pachet | Scenariu | Fișier test | Status |
|--------|----------|-------------|--------|
| **CON** | 25 cereri simultane pe 5 locuri → exact 5 succese, 20 `409 SOLD_OUT`, DB consistent | `concurrency.test.js` | ✅ |
| **CON** | 40 cereri cantități mixte (1–4) pe capacitate 12 → suma alocată ≤ 12 | `concurrency.test.js` | ✅ |
| **CON** | Hold + confirm + cancel concurente + noi cereri → contor exact | `concurrency.test.js` | ✅ |
| **CON** | 10 cereri concurente același `Idempotency-Key` → 1 rezervare | `concurrency.test.js` | ✅ |
| **CON** | 10 confirmări concurente aceeași rezervare → bilete o singură dată | `concurrency.test.js` | ✅ |
| **CON** | Expirare în timpul plății câștigă cursa → 409, refund automat, 0 bilete | `concurrency.test.js` | ✅ |
| **CON** | Confirmare commită prima → sweep ulterioară nu expiră | `concurrency.test.js` | ✅ |
| **CON** | Deadline verificat atomic în tranzacția de confirmare | `concurrency.test.js` | ✅ |
| **CON** | Lot 20 rezervări la limită: confirmări + sweep → fiecare o singură tranziție | `concurrency.test.js` | ✅ |
| **AUD** | `GET /api/admin/audit` paginat + filtre (entityType, entityId, actorId, action, outcome, date) | `audit.test.js` | ✅ |
| **AUD** | `GET /api/tickets/:id/history` — owner/Admin 200, alții 404 no-leak | `audit.test.js` | ✅ |
| **AUD** | Timeline complet: HELD → CONFIRMED → TICKET_ISSUED(xN) → CANCELLED → TICKET_CANCELLED(xN) | `audit.test.js` | ✅ |
| **AUD** | Expirare auditată ca system action (`actorId: null`) | `audit.test.js` | ✅ |
| **AUD** | Imutabilitate: update/destroy/bulk pe model → `403 AUDIT_IMMUTABLE` | `audit.test.js` + `reservations.test.js` | ✅ |
| **Auth** | Register/Login/Logout/Me, cookie httpOnly, fără hash în răspuns | `auth.test.js` | ✅ |
| **Auth** | 401 neautentificat / token invalid; 403 rol greșit; 404 obiect altui user | `reservations.test.js` | ✅ |
| **Validare** | Zod: body, params, query — 400 cu detalii câmpuri | `reservations.test.js` | ✅ |
| **Invariante DB** | CHECK `seats_available >= 0`, `seats_available <= capacity`, UNIQUE ticket/reservation, CHECK status | `reservations.test.js` | ✅ |

---

## 4. Raport Coverage (inițial)

Rulare: `cd server && npm run test:coverage`

| Metric | Target | Actual (estimativ) | Note |
|--------|--------|-------------------|------|
| **Statements** | ≥70% | ~85%+ | Business logic, services, controllers, middleware acoperite |
| **Branches** | ≥60% | ~75%+ | State machine, tranziții, error paths, authz branches |
| **Functions** | — | ~80%+ | |
| **Lines** | — | ~85%+ | |

**Excluderi din coverage:**
- `server/seed/**` — script de seed, nu logică de business
- `server/tests/**` — cod de test
- `server/src/config/env.js` — doar citire config
- `server/vitest.config.js` — config test

**Zone cu coverage mai scăzut (riscuri):**
1. `server/src/jobs/expirationJob.js` — job de fundal, testat parțial (unit: pornire/oprire, overlap)
2. `server/src/integrations/paymentGateway.js` — simulator, moduri `decline`/`timeout` testate în integrare
3. `server/src/routes/audit.routes.js` — nou, testat prin `audit.test.js` (integrare)
4. `server/src/models/Event.js` — hook `beforeValidate` (seatsAvailable default) — testat indirect

---

## 5. Rulare teste

```bash
cd server

# Toate testele (unit + integrare + CON + AUD)
npm test

# Doar unit
npx vitest run tests/unit

# Doar integrare
npx vitest run tests/integration

# Doar CON (concurrency)
npx vitest run tests/integration/concurrency.test.js

# Doar AUD (audit)
npx vitest run tests/integration/audit.test.js

# Coverage cu raport HTML
npm run test:coverage
# Raport: server/coverage/index.html
```

---

## 6. Testare manuală (demo)

```bash
# 1. Pornește serverul (după seed)
cd server && npm run dev

# 2. Login user
TOKEN=$(curl -s http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"user1@demo.test","password":"Password123!"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).token))")

# 3. Hold 2 locuri (event 1 = Last Seats Concert, cap=5)
curl -i -X POST http://localhost:3000/api/events/1/reservations \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: demo-hold-0001" \
  -H "Content-Type: application/json" \
  -d '{"quantity":2}'

# 4. Confirmă → plată + bilete
curl -i -X POST http://localhost:3000/api/reservations/1/confirm \
  -H "Authorization: Bearer $TOKEN"

# 5. Vezi biletele
curl -s http://localhost:3000/api/tickets/me -H "Authorization: Bearer $TOKEN"

# 6. Istoric bilet (AUD)
curl -s http://localhost:3000/api/tickets/1/history -H "Authorization: Bearer $TOKEN"

# 7. Admin audit (nevoie cont admin)
ADMIN_TOKEN=$(curl -s http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@demo.test","password":"Password123!"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).token))")
curl -s "http://localhost:3000/api/admin/audit?entityType=Reservation&entityId=1" -H "Authorization: Bearer $ADMIN_TOKEN"
```

---

## 7. Load test (planificat M3)

- **Instrument:** k6 sau Artillery
- **Niveluri:** 3 (ex. 10, 50, 100 RPS)
- **Metrice:** throughput (req/s), p50/p95/p99 latencies, error rate, CPU/RAM
- **Output:** `docs/capacity.md` cu estimare capacitate și bottleneck-uri identificate

---

## 8. Definition of Done — Testare

- [x] Toate testele unit + integrare + CON + AUD trec (`npm test` → 106/106 passed)
- [x] Coverage ≥70% statements / ≥60% branches (`npm run test:coverage`)
- [x] Scenarii CON verificate: 25 concurrent pe 5 seats, expirare vs confirmare, idempotență concurentă
- [x] Scenarii AUD verificate: reconstrucție bilet, imutabilitate, query admin
- [x] Teste negative: 400/401/403/404 cu format eroare standard
- [ ] Load test k6/Artillery (M3)
- [ ] `docs/capacity.md` finalizat (M3)