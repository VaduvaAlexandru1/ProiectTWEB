# ADR 002 — Jurnalizare imutabilă și reconstrucția ciclului de viață a biletului (Pachetul AUD)

- **Statut:** Acceptat
- **Data:** 2026-12-30
- **Autor:** Tudor Sebastian

## 1. Problema și contextul

Aplicația trebuie să ofere un jurnal de audit **append-only** (doar adăugare, niciodată modificare/ștergere) care să permită:
1. Reconstrucția completă a ciclului de viață al unui bilet (creare rezervare → confirmare/plată → emitere bilet → anulare/expirare).
2. Verificarea că utilizatorii obișnuți **nu pot modifica sau șterge** înregistrările de audit.
3. Interogare administrativă paginată și filtraibilă a jurnalului.

Riscul principal: un utilizator sau un proces compromiș ar putea șterge urmele unei acțiuni critice (ex. confirmare plată, emitere bilet), făcând imposibilă investigarea fraudelor sau a erorilor.

## 2. Alternative analizate

### Alternativa A — Tabel de audit tranzacțional (Alegerea noastră)
- **Descriere:** Un singur tabel `audit_logs` populat **în aceeași tranzacție DB** ca operația de business (rezervare, confirmare, expirare, anulare). Hook-uri Sequelize `beforeUpdate` / `beforeDestroy` / `beforeBulkUpdate` / `beforeBulkDestroy` aruncă eroare dacă cineva încearcă să modifice/ștergă rânduri.
- **Avantaje:**
  - Atomicitate: schimbarea de business și log-ul audit commit sau rollback împreună.
  - Simplicitate: un singur model, un singur tabel, interogări SQL standard.
  - Performanță: indexuri pe `(entity_type, entity_id)` și `actor_id` fac query-urile rapide.
  - Siguranță: imutabilitatea este impusă la nivel de ORM (hook-uri) și poate fi consolidată la nivel de DB cu trigger-e.
- **Dezavantaje:**
  - Tabelul crește necontrolat (mitigat: arhivare periodică, partitioning opțional).
  - Hook-urile Sequelize nu intercepă `DELETE FROM audit_logs` executat direct în SQL (mitigat: cont DB dedicat fără `DROP`/`DELETE` rights, sau trigger DB).

### Alternativa B — Event Sourcing (append-only event store separat)
- **Descriere:** Fiecare schimbare de stare este un evenitm salvat într-un event store dedicat (ex. tabela `events` cu `aggregate_id`, `version`, `payload`). Starea curentă se reconstruește re-jucând evenimentele.
- **Avantaje:** Audit nativ, time-travel, rebuild ușor.
- **Dezavantaje:** Complexitate RIDICATĂ (CQRS, proiectii, snapshotting, idempotență evenimente); over-engineering pentru cerințele actuale; necesită schimbare fundamentală a arhitecturii.

### Alternativa C — Trigger-e la nivel de bază de date
- **Descriere:** Trigger-e `AFTER INSERT/UPDATE/DELETE` pe tabelele critice (`reservations`, `tickets`, `events`) care scriu în `audit_logs`.
- **Avantaje:** Imutabilitate garantată de DB, independent de codul aplicației.
- **Dezavantaje:** Logica de business (ce se auditează, `before`/`after` semantic) scrie în SQL procedural; greu de testat unitar; Sequelize nu știe de trigger-uri (poate returna date vechi).

### Alternativa D — Log structurat în fișier / serviciu extern (ex. Elastic, Loki)
- **Descriere:** Aplicația scrie JSON lines în fișier sau trimite la un colector de loguri.
- **Avantaje:** Separare completă, scalabilitate.
- **Dezavantaje:** Nu e tranzacțional (poate pierde log-uri la crash); nu permite `JOIN` cu datele de business; cost operare suplimentar; nu satisface cerința „reconstrucție completă bilet din audit”.

## 3. Decizia

Am ales **Alternativa A**: tabel `audit_logs` populat tranzacțional (`recordAudit(tx, ...)`) + hook-uri Sequelize `beforeUpdate/beforeDestroy/beforeBulkUpdate/beforeBulkDestroy` care blochează modificarea/ștergerea.

**Detalii implementare:**
- `auditService.record({ actorId, action, entityType, entityId, outcome, before, after, metadata }, transaction)` — apelat **într-o singură tranzacție** cu mutația de business.
- `AuditLog` model: `updatedAt: false`, hook-uri care aruncă `AppError(403, 'AUDIT_IMMUTABLE', ...)`.
- Indexuri: `entity_type + entity_id` (reconstrucție entitate), `actor_id` (filtrare actor).
- Endpoint-uri:
  - `GET /api/admin/audit` — doar ADMIN, paginat, filtre `entityType`, `entityId`, `actorId`, `action`, `outcome`, `from`, `to`.
  - `GET /api/tickets/:id/history` — owner sau ADMIN, returnează timeline cronologic: rezervare (HELD/CONFIRMED/EXPIRED/CANCELLED) + bilete (ISSUED/CANCELLED) pentru biletul cerut și frații săi din aceeași rezervare.

## 4. Verificare și teste (reproducibile)

Testate automat în `server/tests/integration/audit.test.js` (`npm test`):

1. **Admin audit query**: paginare, filtrare după toate câmpurile, ordonare `createdAt DESC, id DESC`.
2. **Acces controlat**: 401 neautentificat, 403 user obișnuit pe `/api/admin/audit`.
3. **Ticket history**: owner și ADMIN accesează; alt user primește 404 (fără leak de existență).
4. **Reconstrucție completă**: timeline conține `RESERVATION_HELD`, `RESERVATION_CONFIRMED`, `TICKET_ISSUED` (x quantity), `RESERVATION_CANCELLED`, `TICKET_CANCELLED` (x quantity) în ordine cronologică.
5. **Expirare**: auditată ca `actorId: null` (system action).
6. **Imutabilitate**: încercarea de `update`/`destroy`/`bulkUpdate`/`bulkDestroy` pe modelul `AuditLog` eșuează cu `403 AUDIT_IMMUTABLE`; nu există endpoint-uri PATCH/DELETE pe `/api/admin/audit`.

## 5. Limite cunoscute

- **Creștere necontrolată a tabelului**: în producție cu volum mare, `audit_logs` va deveni mare. Soluții: particionare lunară, arhivare în tabel `audit_logs_archive` + job de curățenie, sau migrare la event store dedicat.
- **Hook-uri Sequelize nu protejează împotriva `DELETE` direct în SQL**: un admin DB cu acces la `sqlite3` CLI poate șterge rânduri. Mitigare: contul de aplicație nu are `DROP`/`DELETE` pe tabel (doar `INSERT`/`SELECT`), backup-uri regulate, WAL mode.
- **Nu există semnătură criptografică pe rânduri** (hash-chain / Merkle tree) pentru a detecta inserții ulteriorite malicioase. Pentru non-repudiere puternică, ar trebui adăugat `hash_prev` + semnătură periodică.
- **`actorId` nullable**: acțiunile de sistem (expirare job) au `actorId = null`. Pentru audit complet, ar trebui un `system_actor` dedicat sau coloană `source ENUM('user','system','migration')`.

## 6. Referințe

- Implementare: `server/src/models/AuditLog.js`, `server/src/services/auditService.js`, `server/src/routes/audit.routes.js`
- Teste: `server/tests/integration/audit.test.js`
- ADR concomitent: [ADR 001 — Concurență](001-concurrency.md)