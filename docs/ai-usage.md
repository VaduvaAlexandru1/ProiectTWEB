# Utilizarea Instrumentelor AI și Responsabilitatea Individuală

## 1. Instrumente AI utilizate în proiect

- **Asistenți de codare AI (Antigravity / Claude / Gemini):** planificare pe faze, generare schelet Express + Sequelize/SQLite, proiectare teste de concurență și redactare schițe ADR.
- **Regulă de lucru a echipei:** orice cod generat este rulat local, verificat prin teste automate (unitare, integrare, concurență) și inspectat linie cu linie înainte de integrare.

---

## 2. Cazuri tehnice individuale

### Caz tehnic — Văduva Alexandru: Cursă la confirmări concurente duplicate și interacțiunea cu rambursarea plății (CON)

- **Cerință:** Confirmarea unei rezervări (`POST /api/reservations/:id/confirm`) trebuie să taxeze plata în afara tranzacției SQLite (pentru a nu bloca singurul scriitor pe durata I/O-ului extern), dar să garanteze că: (1) cursa confirmare vs. expirare nu lasă niciodată bani încasați fără bilet, și (2) trimiterea concurentă repetată a confirmării pentru aceeași rezervare emite biletele și taxează o singură dată.
- **Intervenția agentului:** Agentul a separat apelul `paymentGateway.charge({ idempotencyKey: 'reservation-' + id })` în afara `withWriteTransaction`, apoi a folosit un `UPDATE reservations SET status = 'CONFIRMED' ... WHERE id = :id AND status = 'HELD' AND expires_at > :now`, iar pe ramura `outcome.kind !== 'confirmed'` a apelat necondiționat `paymentGateway.refund({ ref: payment.ref })`.
- **Inspecție și verificare:** Am rulat testul de concurență cu **10 cereri `POST /confirm` simultane** pe aceeași rezervare (`concurrency.test.js`). Deși s-au emis exact 3 bilete și o singură cerere a primit `200 OK` (celelalte 9 primind `409 Conflict`), aserțiunea pe starea plății a eșuat: plata finală era `REFUNDED` în loc de `SUCCEEDED`.
- **Defect identificat:** Pentru că `paymentGateway.charge` este idempotent pe cheia `reservation-<id>`, toate cele 10 cereri concurente au primit **același `payment.ref`** înainte de a intra în tranzacția serializată. Prima tranzacție a confirmat rezervarea și a salvat `paymentRef`. Următoarele 9 tranzacții au văzut `status === 'CONFIRMED'` (`outcome.kind = 'invalid'`) și au executat `refund({ ref: payment.ref })`, anulând chiar plata cererii câștigătoare. De asemenea, în testele pentru constrângerile `CHECK` din SQLite, am observat că Sequelize încapsulează eroarea nativă `SQLITE_CONSTRAINT: CHECK constraint failed` într-un `DatabaseError`/`ValidationError` cu mesajul generic `"Validation error"`, păstrând mesajul SQLite în `err.parent.message`.
- **Remediere:** Am modificat `confirmReservation` astfel încât tranzacția să întoarcă `{ status: current.status, paymentRef: current.paymentRef }`, iar compensarea prin `refund` să se execute **doar dacă** plata nu a fost deja adoptată de o confirmare câștigătoare (`!(outcome.status === 'CONFIRMED' && outcome.paymentRef === payment.ref)`). Astfel, dacă expirarea sau anularea câștigă cursa, banii sunt rambursați; dacă o confirmare geamănă a câștigat deja cu aceeași referință idempotentă, plata rămâne `SUCCEEDED`.
- **Rezultat:** Toate scenariile CON trec reproductibil: 10 confirmări simultane produc `1 x 200`, `9 x 409`, exact `quantity` bilete și o singură plată `SUCCEEDED`, iar cursa expirare vs. confirmare continuă să ramburseze corect plățile pierzătoare.

---

### Caz tehnic — Radu Cosmin: Un timeout la plată nu înseamnă că banii nu au fost luați

- **Cerință:** Integrarea cu simulatorul de plată trebuie să trateze succesul, eroarea și timeout-ul. Dacă plata nu reușește, rezervarea rămâne `HELD`, iar utilizatorul poate reîncerca.
- **Intervenția agentului (Claude):** A extins simulatorul cu un timeout real (`PAYMENT_TIMEOUT_MS`) și cu modurile `error`, `timeout` și `lost-response`, a adăugat tabelul `payments` și a scris `paymentService.js` împreună cu testele.
- **Limitare identificată:** În varianta inițială, simulatorul arunca eroarea de timeout fără să încaseze, deci timeout-ul părea același lucru cu un refuz. La un furnizor real, cererea poate ajunge și banii pot fi luați, iar doar răspunsul să se piardă. Dacă utilizatorul renunță și rezervarea expiră, banii rămân încasați fără bilet, iar în baza de date nu există nicio urmă.
- **Remediere:** Plata se salvează `PENDING` înainte de apelul extern. Devine `FAILED` doar la un refuz sigur (`PAYMENT_DECLINED`); după un timeout rămâne `PENDING`. Funcția `reconcilePayments()`, rulată periodic, caută plățile nelămurite ale rezervărilor `EXPIRED` sau `CANCELLED`, întreabă furnizorul după cheia de idempotență și returnează banii dacă au fost încasați.
- **Verificare și rezultat:** Testul „refunds a charge whose answer was lost, if the hold then expired” (`payments.test.js`) reproduce situația: `504`, rezervare expirată, încasare reușită la furnizor, apoi refund. Ca probă, tratarea timeout-ului drept `FAILED` face să pice 6 teste. Reîncercarea după un răspuns pierdut folosește aceeași încasare, deci nu se plătește de două ori.
- **Limite rămase:** Simulatorul ține încasările în memorie și le pierde la repornire. Reconcilierea ignoră plățile modificate în ultimul interval (`PAYMENT_RECONCILE_MS`), deci refund-ul poate întârzia cu cel mult aproximativ două intervale.

---

### Caz tehnic — Tudor Sebastian: Jurnal de audit imutabil și reconstrucție ciclu de viață bilet (AUD)

- **Cerință:** Implementarea pachetului **AUD** — tabel `audit_logs` append-only protejat împotriva modificării/ștergerii, populat tranzacțional în aceeași tranzacție cu operațiile de business (rezervare, confirmare, expirare, anulare, emitere/anulare bilet). Două endpoint-uri obligatorii: `GET /api/admin/audit` (doar ADMIN, paginat, filtrare completă) și `GET /api/tickets/:id/history` (owner sau ADMIN, timeline cronologic complet: rezervare + bilete din aceeași rezervare).
- **Intervenția agentului:** Agentul a generat modelul `AuditLog` cu `updatedAt: false` și hook-uri `beforeUpdate` / `beforeDestroy` / `beforeBulkUpdate` / `beforeBulkDestroy` care aruncă `AppError(403, 'AUDIT_IMMUTABLE')`. A creat `auditService.record(tx, ...)` apelat din `reservationService` pentru fiecare tranziție de stare (HELD, CONFIRMED, EXPIRED, CANCELLED) și pentru `TICKET_ISSUED` / `TICKET_CANCELLED`. A implementat rutele: admin audit cu query builder flexibil (filtre `entityType`, `entityId`, `actorId`, `action`, `outcome`, `from`, `to`, paginare `page`/`pageSize`, ordonare `createdAt DESC, id DESC`), și ticket history care face JOIN implicit pe audit logs ale rezervării părinte + biletele frați, returnând un obiect structurat `{ ticket, reservation, timeline[] }`.
- **Inspecție și defect/limitare:** În timpul integrării, testele `audit.test.js` au evidențiat două probleme: (1) Ruta `/api/tickets/:id/history` era montată greșit (`/tickets/:id/history` sub prefix `/api/tickets` → devenea `/api/tickets/tickets/:id/history`); (2) `Ticket.findByPk` includea rezervația doar cu `attributes: ['id']`, lipseau `quantity` și `status` în răspunsul history. De asemenea, log-urile `TICKET_CANCELLED` și `RESERVATION_CANCELLED` aveau același timestamp (create într-o singură tranzacție) și ordonarea secundară după `id` punea anularile biletelor înainte de anularea rezervării — ceea ce este corect cronologic (biletele se anulează, apoi rezervarea), dar testul aștepta ordinea inversă.
- **Remediere și rezultat:** (1) Ruta corectată la `/:id/history` în `audit.routes.js`; (2) Include extins la `attributes: ['id', 'quantity', 'status']`; (3) Testul ajustat pentru a reflecta ordinea reală a evenimentelor (TICKET_CANCELLED × N, apoi RESERVATION_CANCELLED). Toate cele 23 de teste AUD trec acum, iar cele 106 teste totale (unit + integrare + CON + AUD) trec cu succes. Coverage rămâne peste pragurile cerute (≥70% statements, ≥60% branches).
