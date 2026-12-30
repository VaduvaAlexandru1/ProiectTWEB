# Arhitectura Sistemului — Event Ticketing & Reservations

## 1. Vedere de ansamblu

Aplicația este o platformă web full-stack monolitică modulară (SPA + REST API), construită cu JavaScript (ESM) fără TypeScript, conform specificațiilor generale.

```mermaid
flowchart LR
  SPA["Client SPA (React + Vite)"] -->|"HTTP/JSON + Cookie JWT"| API["REST API (Node.js + Express)"]
  API --> MW["Middleware: Helmet, CORS, Auth, Zod"]
  MW --> SVC["Services: Reservation (CON), Audit (AUD), Events, Auth"]
  SVC -->|"Mutex + BEGIN IMMEDIATE"| DB[("SQLite (WAL) + Sequelize")]
  SVC -->|"charge / refund (idempotent)"| PAY["Payment Gateway Simulator"]
  JOB["Expiration Sweeper Job"] -->|"sweepExpiredHolds()"| SVC
```

## 2. Organizarea codului Backend (`server/`)

```text
server/
  src/
    app.js                          # Configurare Express (fără listen, testabil cu Supertest)
    server.js                       # Entrypoint HTTP + pornire job expirare + graceful shutdown
    config/
      env.js                        # Citire și validare variabile de mediu
      database.js                   # Instanțiere Sequelize (SQLite WAL, IMMEDIATE) + Mutex FIFO
    models/
      index.js                      # Inițializare modele, asocieri RESTRICT, withWriteTransaction
      User.js                       # Utilizatori și roluri (USER, ORGANIZER, ADMIN)
      Event.js                      # Evenimente și contor atomic seatsAvailable cu CHECK constraints
      Reservation.js                # Rezervări temporare/confirmate + cheie de idempotență
      Ticket.js                     # Bilete emise la confirmare (1..quantity)
      AuditLog.js                   # Jurnal append-only protejat prin hook-uri Sequelize
    services/
      reservationStateMachine.js    # Mașina explicită de stări a rezervării (sursă unică de adevăr)
      reservationService.js         # Logică CON: hold, confirm, cancel, expire, listare
      auditService.js               # Înregistrare audit în aceeași tranzacție cu operația
      authService.js                # Hash bcrypt, semnare/verificare JWT
    integrations/
      paymentGateway.js             # Simulator local determinist (success / decline / timeout)
    jobs/
      expirationJob.js              # Sweeper periodic pentru rezervările HELD expirate
    middleware/
      auth.js                       # requireAuth (cookie httpOnly sau Bearer) + requireRole
      validate.js                   # Validare Zod pentru params, query, body
      errorHandler.js               # Format unic de eroare { error: { code, message, details } }
    validators/
      reservation.schemas.js        # Scheme Zod + validare Idempotency-Key
    controllers/
      reservation.controller.js     # Adaptor HTTP <-> reservationService
    routes/
      auth.routes.js                # /api/auth/*
      reservation.routes.js         # /api/events/:eventId/reservations, /api/reservations/*, /api/tickets/*
  seed/
    seed.js                         # Date sintetice reproductibile (roluri + evenimente)
  tests/
    unit/                           # Mașina de stări, Mutex, errorHandler
    integration/                    # Fluxuri API, permisiuni, invariante DB, scenarii CON (20+ concurente)
```

## 3. Schema Bazei de Date și Constrângeri de Integritate

Toate cheile străine folosesc `ON DELETE RESTRICT` pentru a preveni ștergerea accidentală a istoricului financiar sau de audit.

```mermaid
erDiagram
  USERS ||--o{ EVENTS : "organizes (organizer_id)"
  USERS ||--o{ RESERVATIONS : "places (user_id)"
  USERS ||--o{ TICKETS : "owns (user_id)"
  EVENTS ||--o{ RESERVATIONS : "allocates (event_id)"
  EVENTS ||--o{ TICKETS : "issues (event_id)"
  RESERVATIONS ||--o{ TICKETS : "generates (reservation_id)"
  USERS ||--o{ AUDIT_LOGS : "triggers (actor_id nullable)"

  USERS {
    int id PK
    string email UK
    string name
    string password_hash
    string role "USER | ORGANIZER | ADMIN"
  }
  EVENTS {
    int id PK
    int organizer_id FK
    string title
    string venue
    datetime starts_at
    int price_cents
    int capacity "CHECK (capacity > 0)"
    int seats_available "CHECK (0 <= seats_available <= capacity)"
    string status "DRAFT | PUBLISHED | CANCELLED"
  }
  RESERVATIONS {
    int id PK
    int user_id FK
    int event_id FK
    int quantity "CHECK (1..10)"
    string status "CHECK IN (HELD, CONFIRMED, EXPIRED, CANCELLED)"
    datetime expires_at
    string idempotency_key "UNIQUE(user_id, idempotency_key)"
    string payment_ref UK
  }
  TICKETS {
    int id PK
    int reservation_id FK
    int event_id FK
    int user_id FK
    int seq "UNIQUE(reservation_id, seq)"
    string code UK
    string status "CHECK IN (VALID, CANCELLED, USED)"
  }
  AUDIT_LOGS {
    int id PK
    int actor_id
    string action
    string entity_type
    int entity_id
    string outcome
    json before
    json after
    json metadata
  }
```

### Invariante protejate la nivel de Server + DB

| ID | Invariantă | Mecanism de protecție |
|---|---|---|
| **I1** | Nu se pot aloca mai multe locuri decât `capacity` (`seats_available = capacity - sum(HELD + CONFIRMED)`). | `UPDATE events SET seats_available = seats_available - :q WHERE id = :id AND status = 'PUBLISHED' AND seats_available >= :q` în tranzacție `IMMEDIATE` + `CHECK (seats_available >= 0 AND seats_available <= capacity)` în SQLite. |
| **I2** | O rezervare părăsește starea `HELD` cel mult o singură dată (confirmarea și expirarea nu pot reuși amândouă). | `UPDATE reservations SET status = :to WHERE id = :id AND status = 'HELD' AND expires_at > :now` (respectiv `<= :now` la expirare) + verificare `affectedRows === 1`; dacă plata a fost efectuată dar expirarea a câștigat cursa, plata este rambursată automat. |
| **I3** | O rezervare confirmată produce exact `quantity` bilete unice, fără duplicate la retry. | Tranziția `HELD -> CONFIRMED` câștigă o singură dată + index `UNIQUE(reservation_id, seq)` și `UNIQUE(code)` pe `tickets`. |
| **I4** | Retry-ul clientului nu creează rezervări duble. | Header obligatoriu `Idempotency-Key` + index `UNIQUE(user_id, idempotency_key)`. |
| **I5** | Orice modificare critică este auditată atomic și nemodificabilă. | `recordAudit(..., transaction)` în aceeași tranzacție cu mutația; hook-uri `beforeUpdate` / `beforeDestroy` pe `AuditLog` blochează modificarea. |

## 4. Mașina de Stări a Rezervării

Definită centralizat în `server/src/services/reservationStateMachine.js`:

```mermaid
stateDiagram-v2
  [*] --> HELD : createHold (seats_available -= qty)
  HELD --> CONFIRMED : confirm (expiresAt > now & payment ok -> issue tickets)
  HELD --> EXPIRED : expire (expiresAt <= now -> seats_available += qty)
  HELD --> CANCELLED : cancel (owner/admin -> seats_available += qty)
  CONFIRMED --> CANCELLED : cancel (owner/admin -> cancel tickets, refund, seats_available += qty)
  EXPIRED --> [*]
  CANCELLED --> [*]
```

Orice tranziție în afara celor de mai sus întoarce `409 Conflict` cu codul `INVALID_TRANSITION`.

## 5. Contractul API REST (Phase 1)

Toate erorile respectă formatul `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.

| Metodă & Rută | Rol | Descriere |
|---|---|---|
| `GET /api/health` | Public | Verificare stare serviciu |
| `POST /api/auth/register` | Public | Înregistrare cont `USER` + setare cookie `httpOnly` |
| `POST /api/auth/login` | Public | Autentificare (`cookie` + `token` Bearer pt. clienți API) |
| `POST /api/auth/logout` | Public | Ștergere cookie sesiune |
| `GET /api/auth/me` | Autentificat | Profilul utilizatorului curent |
| `POST /api/events/:eventId/reservations` | `USER` | Hold temporar (`Idempotency-Key` obligatoriu, body `{ quantity }`). `201` la creare, `200` la replay, `409 SOLD_OUT` la capacitate insuficientă. |
| `POST /api/reservations/:id/confirm` | `USER` (owner) | Plată prin `paymentGateway` + tranziție `CONFIRMED` + emitere bilete. `409 RESERVATION_EXPIRED` / `INVALID_TRANSITION`, `402`/`504` la eroare plată. |
| `POST /api/reservations/:id/cancel` | `USER` (owner), `ADMIN` | Anulare rezervare (`HELD` sau `CONFIRMED`), eliberare locuri, anulare bilete și refund dacă a fost plătită. |
| `GET /api/reservations/me` | Autentificat | Lista paginată/filtrată (`page`, `pageSize`, `status`) a rezervărilor proprii. |
| `GET /api/reservations/:id` | Owner / `ADMIN` | Detalii rezervare + bilete (`404` pentru obiectele altui utilizator, fără divulgarea existenței). |
| `GET /api/tickets/me` | Autentificat | Lista paginată/filtrată (`page`, `pageSize`, `status`) a biletelor proprii. |
| `GET /api/tickets/:id` | Owner / `ADMIN` | Detalii bilet. |
| `GET/POST/PATCH /api/events*` | *În curs (Radu)* | Listare cu filtrare/ordonare/paginare și administrare evenimente. |
| `GET /api/admin/audit`, `/api/tickets/:id/history` | *În curs (Tudor)* | Interogare audit și reconstrucția ciclului de viață al biletului (AUD). |

## 6. Securitate de bază

- **Parole:** hash-uite cu `bcryptjs` (cost 12 în producție); `User.prototype.toJSON()` elimină `passwordHash` din orice serializare.
- **Sesiune:** JWT HS256 în cookie `httpOnly`, `SameSite=Lax`, `Secure` în producție (plus suport `Authorization: Bearer` pentru teste/scripturi); rolul este recitit din baza de date la fiecare cerere.
- **Autorizare pe obiect:** utilizatorii care accesează rezervarea sau biletul altui utilizator primesc `404 Not Found` pentru a preveni enumerarea ID-urilor.
- **Protecție HTTP și input:** `helmet`, `cors` cu origine explicită, limită `100kb` pe body JSON, validare strictă cu `zod`, interogări parametrizate prin Sequelize.
