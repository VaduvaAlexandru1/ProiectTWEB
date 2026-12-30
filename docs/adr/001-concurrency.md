# ADR 001 — Controlul concurenței și consistența alocării locurilor (Pachetul CON)

- **Statut:** Acceptat
- **Data:** 2026-12-30
- **Autor:** Văduva Alexandru

## 1. Problema și contextul

În aplicația de rezervări și bilete la evenimente, mai mulți utilizatori concurează simultan pentru o resursă limitată (ultimele locuri ale unui eveniment), în timp ce un proces de fundal expiră rezervările temporare (`HELD`) care au depășit termenul `HOLD_TTL_SECONDS`.

Fără control explicit al concurenței apar două defecte clasice:
1. **Supraalocare (lost update / check-then-act):** 25 de cereri citesc simultan `seats_available = 5`, toate trec de verificarea în memorie și emit mai mult de 5 rezervări.
2. **Cursă între confirmare și expirare:** utilizatorul inițiază plata chiar înainte de `expiresAt`; în timp ce plata este în curs, jobul de expirare eliberează locurile și marchează rezervarea `EXPIRED`, iar confirmarea suprascrie starea în `CONFIRMED` — rezultând locuri vândute de două ori sau bani încasați fără bilet.

Tehnologia bazei de date este **SQLite** accesată prin **Sequelize** (`sqlite3` / `node-sqlite3`). Particularitate critică observată în codul Sequelize (`dialects/sqlite/connection-manager.js`): pentru baze de date pe fișier, Sequelize deschide **o conexiune fizică nouă pentru fiecare tranzacție**, iar SQLite permite **un singur scriitor activ la un moment dat** la nivel de fișier.

## 2. Alternative analizate

### Alternativa A — Verificare în aplicație (`SELECT` apoi `INSERT`/`UPDATE`) în tranzacție implicită `DEFERRED`
- **Descriere:** `SELECT seats_available` -> `if (seats >= qty)` -> `UPDATE`.
- **Avantaje:** Simplu de scris cu ORM-ul.
- **Dezavantaje:** În SQLite, două conexiuni în `BEGIN DEFERRED` obțin amândouă lock de citire (`SHARED`), iar când prima încearcă upgrade la `RESERVED` pentru scriere, a doua primește imediat `SQLITE_BUSY` (deadlock detectat de SQLite, nu așteaptă `busy_timeout`). În plus, sub concurență pe `node-sqlite3`, așteptările în C++ pot ocupa toate cele 4 fire din `libuv` threadpool, blocând chiar conexiunea care deține lock-ul.

### Alternativa B — Optimistic Locking (coloană `version` pe `Event` și `Reservation`)
- **Descriere:** `UPDATE events SET seats_available = :new, version = version + 1 WHERE id = :id AND version = :v`, urmat de retry în buclă la `affectedRows === 0`.
- **Avantaje:** Portabil pe orice SGBD; nu ține lock-uri pe durata citirii.
- **Dezavantaje:** La „hot spot” (25 utilizatori pe același eveniment), 24 din 25 cereri eșuează la prima încercare și reiau bucla, generând $O(N^2)$ interogări pe singurul scriitor SQLite.

### Alternativa C — Tranzacții `BEGIN IMMEDIATE` serializate în proces + `UPDATE` atomic condiționat + constrângeri DB (Alegerea noastră)
- **Descriere:**
  1. Un mutex asincron FIFO în proces (`withWriteTransaction`) serializează intrarea în tranzacțiile de scriere `BEGIN IMMEDIATE` fără a bloca threadpool-ul `libuv` și fără furtuni de `SQLITE_BUSY`.
  2. Alocarea locurilor folosește o singură instrucțiune atomică:
     `UPDATE events SET seats_available = seats_available - :qty WHERE id = :id AND status = 'PUBLISHED' AND seats_available >= :qty` și verifică `affectedRows === 1`.
  3. Tranzițiile de stare ale rezervării folosesc `UPDATE reservations SET status = :to ... WHERE id = :id AND status = 'HELD' AND expires_at > :now` (și `<= :now` pentru expirare), decizând câștigătorul după `affectedRows`.
  4. Apelul lent către procesatorul de plăți (`paymentGateway.charge`) rulează **în afara** tranzacției DB; la întoarcere, tranzacția de scriere verifică atomic dacă rezervarea mai este `HELD` și neexpirată. Dacă expirarea a câștigat între timp, plata este rambursată automat (`paymentGateway.refund`).
  5. Constrângerile SQLite `CHECK (seats_available >= 0 AND seats_available <= capacity)`, `UNIQUE(user_id, idempotency_key)` și `UNIQUE(reservation_id, seq)` garantează invariantele chiar și dacă un bug viitor ar ocoli serviciul sau ar rula mai multe procese Node.

## 3. Decizia

Am ales **Alternativa C**: apărare pe trei niveluri — **(1) serializare ordonată FIFO a tranzacțiilor de scriere în proces + WAL + `busy_timeout`**, **(2) `UPDATE` condiționat cu verificarea `affectedRows` pentru contorul de locuri și mașina de stări**, și **(3) constrângeri `CHECK`/`UNIQUE` în schema SQLite ca ultimă linie de apărare**, cu plata externă decuplată de lock-ul DB și compensată prin refund.

În plus, expirarea este aplicată atât **periodic** (`expirationJob`), cât și **lazy** în interiorul tranzacției de `createHold` și `confirmReservation`, astfel încât corectitudinea nu depinde niciodată de frecvența timer-ului.

## 4. Experiment și verificare reproductibilă

Verificările sunt automatizate în `server/tests/integration/concurrency.test.js` și `reservations.test.js` (rulabile cu `cd server && npm test`):

1. **25 cereri HTTP simultane pe un eveniment cu 5 locuri:** exact 5 răspunsuri `201 Created`, exact 20 răspunsuri `409 SOLD_OUT`; în DB `seats_available === 0`, numărul rezervărilor este 5, niciun utilizator duplicat.
2. **40 cereri simultane cu cantități mixte (1–4 locuri) pe capacitate 12:** suma cantităților alocate nu depășește 12, iar `seats_available === capacity - sum(HELD + CONFIRMED)`.
3. **Hold-uri, confirmări, anulări și cereri noi simultane:** contorul `seats_available` rămâne exact egal cu `capacity - ocupate`, iar fiecare rezervare `CONFIRMED` are exact `quantity` bilete `VALID`.
4. **Cursa expirare vs. confirmare (1 rezervare cu latență pe plată + lot de 20 rezervări concurente la limită):** fiecare rezervare are exact o singură tranziție din `HELD` (verificat și în `audit_logs`); rezervările expirate în timpul plății au `0` bilete și plata în stare `REFUNDED`.
5. **Idempotență concurentă:** 10 cereri simultane cu același `Idempotency-Key` produc o singură rezervare (`1 x 201`, `9 x 200`); 10 confirmări simultane pe aceeași rezervare emit biletele o singură dată și nu rambursează din greșeală plata câștigătoare.
6. **Constrângeri DB:** interogări SQL brute care încearcă `seats_available = -1` sau `seats_available > capacity` sunt respinse de SQLite cu `CHECK constraint failed`.

## 5. Limite cunoscute

- **Un singur proces scriitor optim:** Mutex-ul FIFO elimină contenția doar în interiorul unui singur proces Node.js. Dacă s-ar rula mai multe instanțe Node peste același fișier SQLite, corectitudinea rămâne garantată de `BEGIN IMMEDIATE` + `UPDATE` condiționat + `CHECK`/`UNIQUE`, însă latența ar crește din cauza așteptării pe `busy_timeout` între procese. Pentru scalare orizontală reală pe mai multe noduri, baza de date ar trebui migrată la PostgreSQL (unde `UPDATE ... WHERE` ia lock la nivel de rând, nu pe întregul fișier).
- **Fereastra de compensare la plată:** Între `paymentGateway.charge()` și `paymentGateway.refund()` (când expirarea câștigă cursa), un crash brusc al procesului lasă o plată nelămurită. Ea rămâne `PENDING` în tabelul `payments` și este returnată de `reconcilePayments()` după ce rezervarea expiră sau este anulată. Limita rămasă: simulatorul își ține încasările în memorie, deci le pierde la repornire.
- **Alocare pe contor, nu pe loc numerotat:** Modelul curent garantează capacitatea numerică (`quantity` locuri). Extensia opțională cu locuri numerotate ar adăuga un index parțial unic pe `(seat_id)` pentru rezervările active.
