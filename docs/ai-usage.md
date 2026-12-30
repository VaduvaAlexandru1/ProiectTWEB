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

### Caz tehnic — Radu Cosmin *(de completat)*

- **Cerință:**
- **Intervenția agentului:**
- **Inspecție și defect/limitare:**
- **Remediere și rezultat:**

---

### Caz tehnic — Tudor Sebastian *(de completat)*

- **Cerință:**
- **Intervenția agentului:**
- **Inspecție și defect/limitare:**
- **Remediere și rezultat:**
