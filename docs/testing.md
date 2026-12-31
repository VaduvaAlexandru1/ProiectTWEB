# Plan de Testare și Raport de Acoperire (Coverage)

**Proiect:** Event Ticketing & Reservations (CON + AUD)  
**Echipă:** Văduva Alexandru, Radu Cosmin, Tudor Sebastian

---

## 1. Strategie de testare

| Nivel | Instrumente | Obiectiv |
|-------|-------------|----------|
| **Unit** | Vitest | Reguli de business și componente izolate (mașina de stări, mutex FIFO, maparea erorilor, simulatorul de plată, joburile periodice). |
| **Integrare** | Vitest + Supertest | Fluxuri HTTP complete pe bază SQLite pe fișier (câte o bază izolată per fișier de test): auth, evenimente, rezervări, plăți, invariante DB. |
| **CON (pachet obligatoriu)** | Vitest + Supertest | Scenarii concurente: 25–40 cereri simultane pe capacitate limitată, reducere de capacitate concurentă cu hold-uri, expirare vs. confirmare, idempotență concurentă. |
| **AUD (pachet obligatoriu)** | Vitest + Supertest | Reconstrucția ciclului de viață al biletului (`/api/tickets/:id/history`), interogare admin paginată/filtrată (`/api/admin/audit`), imutabilitatea jurnalului. |
| **Negative** | Vitest + Supertest | Date invalide (`400`), neautentificat (`401`), rol insuficient (`403`), acces la obiectul altui utilizator (`404` fără divulgarea existenței). |
| **Coverage** | `@vitest/coverage-v8` | Praguri impuse automat în `vitest.config.js`: **>= 70% statements**, **>= 60% branches** pe `server/src/**/*.js` (cu excepția `src/server.js`). |

---

## 2. Structura testelor (`12` fișiere, `171` teste)

```text
server/tests/
  helpers.js                                # DB SQLite per suite, server HTTP partajat, fixtures user/event
  setupEnv.js                               # Variabile de mediu pentru rularea deterministă a testelor
  unit/
    reservationStateMachine.test.js         # Tranziții valide/invalide, stări terminale (16 teste)
    paymentGateway.test.js                  # Moduri success/decline/error/timeout/lost-response, idempotență (7 teste)
    errorHandler.test.js                    # Formatul standard pt. AppError, ZodError, SequelizeError (5 teste)
    mutex.test.js                           # Ordine FIFO și eliberarea lock-ului la excepție (2 teste)
    expirationJob.test.js                   # Rulări periodice, prevenire suprapunere, tratare erori (2 teste)
    paymentReconciliationJob.test.js        # Pornire/oprire și prevenire suprapunere reconciliere (1 test)
  integration/
    events.test.js                          # CRUD, filtrare/ordonare/paginare, publish/cancel, cursă pe capacitate (45 teste)
    reservations.test.js                    # Flux complet hold->confirm->cancel, validare, permisiuni, CHECK/UNIQUE DB (42 teste)
    audit.test.js                           # AUD: /api/admin/audit, /api/tickets/:id/history, imutabilitate (23 teste)
    payments.test.js                        # Înregistrări Payment, timeout/lost-response, reconciliere și refund (12 teste)
    concurrency.test.js                     # CON: 25 useri/5 locuri, 40 cantități mixte, expirare vs confirmare (9 teste)
    auth.test.js                            # Register, login cookie/Bearer, logout, /me, protecție enumerare (7 teste)
```

---

## 3. Scenarii critice acoperite

| Zonă | Scenariu verificat | Fișier |
|------|--------------------|--------|
| **CON** | 25 cereri simultane pe 5 locuri: exact 5 `201`, 20 `409 SOLD_OUT`, `seats_available = 0` în DB | `concurrency.test.js` |
| **CON** | 40 cereri cu cantități mixte (1–4) pe 12 locuri: fără supraalocare, contor egal cu suma rezervărilor active | `concurrency.test.js` |
| **CON** | Hold + confirm + cancel simultane cu cereri noi pe locurile eliberate | `concurrency.test.js` |
| **CON** | 20 hold-uri concurente cu o reducere de capacitate (`PATCH /api/events/:id`) | `events.test.js` |
| **CON** | 10 cereri simultane cu același `Idempotency-Key` -> o singură rezervare; 10 confirmări simultane -> o singură încasare | `concurrency.test.js`, `payments.test.js` |
| **CON** | Expirare vs. confirmare (1 rezervare cu plată lentă + lot de 20 rezervări la limită): o singură tranziție din `HELD`, refund automat la învins | `concurrency.test.js` |
| **AUD** | `GET /api/admin/audit` doar `ADMIN`, paginat și filtrat (`entityType`, `entityId`, `actorId`, `action`, `outcome`, `from`, `to`) | `audit.test.js` |
| **AUD** | `GET /api/tickets/:id/history` reconstruiește cronologic: `RESERVATION_HELD -> PAYMENT_SUCCEEDED -> RESERVATION_CONFIRMED -> TICKET_ISSUED -> TICKET_CANCELLED -> RESERVATION_CANCELLED -> PAYMENT_REFUNDED` | `audit.test.js` |
| **AUD** | Expirarea automată este jurnalizată ca acțiune de sistem (`actorId: null`) | `audit.test.js` |
| **AUD** | Imutabilitate: `update` / `destroy` / `bulkUpdate` / `bulkDestroy` pe `AuditLog` aruncă `403 AUDIT_IMMUTABLE`; nu există rute de modificare | `audit.test.js`, `reservations.test.js` |
| **Events** | Filtrare (`q` fără wildcard injection `%`/`_`, `venue`, `from`, `to`), ordonare (`startsAt`, `title`), paginare stabilă | `events.test.js` |
| **Events** | Anularea unui eveniment anulează atomic rezervările și biletele active și rambursează plățile (inclusiv o plată aflată în zbor) | `events.test.js` |
| **Payments** | Timeout cu răspuns pierdut (`lost-response`): rezervarea rămâne `HELD`, reîncercarea nu taxează dublu, iar dacă expiră, `reconcilePayments()` returnează banii | `payments.test.js` |
| **Auth & DB** | `401` fără/cu token invalid, `403` rol greșit, `404` pe resursele altui user; constrângeri SQLite `CHECK` și `UNIQUE` verificate cu SQL brut | `auth.test.js`, `reservations.test.js` |

---

## 4. Raport de acoperire (Coverage)

Comandă: `cd server && npm run test:coverage`

| Metrică | Prag proiect | Măsurat (v8) |
|---------|--------------|--------------|
| **Statements** | >= 70% | **96.76%** |
| **Branches** | >= 60% | **88.88%** |
| **Functions** | — | **100%** |
| **Lines** | — | **98.60%** |

**Excluderi documentate (`vitest.config.js`):**
- `src/server.js` — doar bootstrap-ul procesului (`listen` + semnale `SIGINT`/`SIGTERM`), în timp ce aplicația Express din `src/app.js` este testată integral (100%);
- `seed/`, `tests/`, `node_modules/` și fișierele de configurare ale uneltelor (`eslint.config.js`, `vitest.config.js`).

**Lacune rămase și riscuri asociate:**
1. **Ramuri de eroare neprevăzută (500) în controllere/rute (`~3–6%` linii neacoperite în `controllers/` și `audit.routes.js`):** ramurile `catch (err) { next(err); }` pentru excepții interne neașteptate din DB; mecanismul central din `errorHandler.js` este însă acoperit prin teste unitare dedicate.
2. **Testare pe un singur proces Node.js:** testele de concurență rulează împotriva unui singur proces HTTP cu SQLite WAL; rularea multi-proces peste același fișier SQLite nu este ținta arhitecturii și este documentată ca limită în `docs/adr/001-concurrency.md`.
3. **Lipsa testelor E2E în browser și a testului de încărcare susținută în această etapă:** sunt planificate pentru etapa următoare (împreună cu interfața React și scriptul k6/Artillery descris în `docs/capacity.md`).

---

## 5. Comenzi de verificare

```bash
cd server

# Toate cele 171 de teste
npm test

# Doar pachetul CON / doar pachetul AUD
npx vitest run tests/integration/concurrency.test.js
npx vitest run tests/integration/audit.test.js

# Coverage (text în consolă + raport HTML în server/coverage/index.html)
npm run test:coverage

# Verificare statică ESLint
npm run lint
```
