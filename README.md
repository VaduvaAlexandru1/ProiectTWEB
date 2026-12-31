# Event Ticketing & Reservations (CON + AUD)

Aplicație full-stack pentru publicarea evenimentelor și rezervarea cu locuri limitate, dezvoltată la disciplina **Tehnologii Web (2026–2027)**.

**Echipa:** Văduva Alexandru, Radu Cosmin, Tudor Sebastian  
**Pachete arhitecturale obligatorii:** `CON` (Concurență și consistență) + `AUD` (Jurnalizare și reconstrucție)

---

## Tehnologii

- **Runtime & API:** Node.js (ESM, fără TypeScript), Express, Zod, Helmet, CORS, JWT (`httpOnly` cookie / Bearer), bcryptjs
- **Persistență:** Sequelize + SQLite (mod WAL, tranzacții `BEGIN IMMEDIATE`, constrângeri `CHECK` și `UNIQUE`)
- **Testare & calitate:** Vitest, Supertest, `@vitest/coverage-v8`, ESLint
- **Frontend (Phase 2/M3):** React + Vite

---

## Instalare și rulare (Backend — Phase 1)

Cerințe: **Node.js >= 20 LTS** și `npm`.

```bash
cd server
npm install
```

Opțional, copiați fișierul de configurare (valorile implicite funcționează direct în modul dezvoltare):

```bash
cp .env.example .env
```

### Inițializare bază de date și date sintetice (Seed)

```bash
cd server
npm run seed
```

Conturi demo create (parola pentru toate: `Password123!`):
- `admin@demo.test`, `admin2@demo.test`, `admin3@demo.test` (`ADMIN`)
- `organizer@demo.test`, `organizer2@demo.test`, `organizer3@demo.test` (`ORGANIZER`)
- `user1@demo.test` .. `user5@demo.test` (`USER`)

Sunt create 11 evenimente: 8 publicate (inclusiv `Last Seats Concert` cu capacitate 5, pentru demonstrații de concurență), 2 `DRAFT` și unul `CANCELLED`, plus cel puțin o rezervare în fiecare stare.

> Seed-ul șterge și recreează toate tabelele. Rulați-l din nou după ce se schimbă modelele, altfel baza veche nu primește constrângerile noi.

### Pornire server

```bash
# Dezvoltare (cu auto-reload)
npm run dev

# Producție (necesită JWT_SECRET setat în mediu)
npm start
```

API-ul ascultă implicit pe `http://localhost:3000` (`GET /api/health` -> `{"status":"ok"}`).

---

## Rulare teste, scenarii CON și coverage

```bash
cd server

# Toate testele (unitare + integrare + pachetul CON)
npm test

# Raport statement & branch coverage (praguri: >=70% statements, >=60% branches)
npm run test:coverage

# Linting
npm run lint
```

Scenariile pachetului **CON** se află în [`server/tests/integration/concurrency.test.js`](server/tests/integration/concurrency.test.js):
- 25 cereri simultane pe 5 locuri disponibile (și 40 cereri cu cantități mixte pe 12 locuri) — fără supraalocare;
- cursa dintre expirare și confirmare (individual și pe lot de 20 rezervări la limită), cu rambursarea automată a plății dacă expirarea câștigă;
- cereri concurente duplicate cu același `Idempotency-Key` și confirmări concurente repetate.

---

## Exemplu rapid de flux cu `curl`

```bash
# 0. Căutare evenimente (public)
curl -s "http://localhost:3000/api/events?q=concert&sort=title&page=1&pageSize=5"

# 1. Login ca utilizator obișnuit
TOKEN=$(curl -s http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"user1@demo.test","password":"Password123!"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).token))")

# 2. Rezervare temporară (hold) pentru 2 locuri la evenimentul 1
ID=$(curl -s -X POST http://localhost:3000/api/events/1/reservations \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: demo-hold-0001" \
  -H "Content-Type: application/json" \
  -d '{"quantity":2}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).reservation.id))")

# 3. Confirmare rezervare -> plată simulată + emitere bilete
curl -i -X POST http://localhost:3000/api/reservations/$ID/confirm \
  -H "Authorization: Bearer $TOKEN"

# 4. Vizualizare bilete emise
curl -s http://localhost:3000/api/tickets/me -H "Authorization: Bearer $TOKEN"
```

### Simularea problemelor de plată

Porniți serverul cu `PAYMENT_MODE` diferit de `success`, de exemplu `PAYMENT_MODE=timeout npm run dev`:

| `PAYMENT_MODE` | Răspuns la confirmare |
|---|---|
| `decline` | `402 PAYMENT_DECLINED` |
| `error` | `502 PAYMENT_UNAVAILABLE` |
| `timeout` | `504 PAYMENT_TIMEOUT`, fără încasare |
| `lost-response` | `504 PAYMENT_TIMEOUT`, dar banii au fost încasați |

În toate cazurile rezervarea rămâne `HELD` și confirmarea se poate reîncerca. Pentru `lost-response`, dacă rezervarea expiră între timp, jobul de reconciliere returnează banii și scrie `[payments] settled 1 payment(s)` în consolă; pentru demonstrație micșorați `HOLD_TTL_SECONDS` și `PAYMENT_RECONCILE_MS`. În PowerShell: `$env:PAYMENT_MODE="timeout"; npm run dev`.

---

## Documentație

- [Cerințe: roluri, fluxuri, criterii de acceptare](docs/requirements.md)
- [Arhitectură, schemă DB, mașina de stări și API](docs/architecture.md)
- [ADR 001 — Concurență și consistență (CON)](docs/adr/001-concurrency.md)
- [ADR 002 — Jurnalizare și reconstrucție (AUD)](docs/adr/002-audit.md)
- [Plan de testare și raport coverage](docs/testing.md)
- [Profil de sarcină și capacitate](docs/capacity.md)
- [Utilizarea AI și cazuri tehnice individuale](docs/ai-usage.md)
