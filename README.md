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
- `admin@demo.test` (`ADMIN`)
- `organizer@demo.test` (`ORGANIZER`)
- `user1@demo.test` .. `user5@demo.test` (`USER`)

Sunt create evenimente publicate (inclusiv `Last Seats Concert` cu capacitate 5, pentru demonstrații de concurență) și un eveniment `DRAFT`.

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
# 1. Login ca utilizator obișnuit
TOKEN=$(curl -s http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"user1@demo.test","password":"Password123!"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).token))")

# 2. Rezervare temporară (hold) pentru 2 locuri la evenimentul 1
curl -i -X POST http://localhost:3000/api/events/1/reservations \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: demo-hold-0001" \
  -H "Content-Type: application/json" \
  -d '{"quantity":2}'

# 3. Confirmare rezervare -> plată simulată + emitere bilete
curl -i -X POST http://localhost:3000/api/reservations/1/confirm \
  -H "Authorization: Bearer $TOKEN"

# 4. Vizualizare bilete emise
curl -s http://localhost:3000/api/tickets/me -H "Authorization: Bearer $TOKEN"
```

---

## Documentație

- [Arhitectură, schemă DB, mașina de stări și API](docs/architecture.md)
- [ADR 001 — Concurență și consistență (CON)](docs/adr/001-concurrency.md)
- [Utilizarea AI și cazuri tehnice individuale](docs/ai-usage.md)
- [Plan Phase 1](PHASE1.md) și [Checklist general M1–M3](TODO.md)
