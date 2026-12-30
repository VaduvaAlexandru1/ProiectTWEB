# Capacitate — profil de sarcină

> **Schiță (Phase 1).** Stabilește ce se va măsura și cum. Nu conține încă rezultate; se completează în M3, după testul de încărcare.

## 1. Date și utilizatori

| Parametru | Valoare | Sursă |
|---|---|---|
| Rezervări inițiate într-o sesiune | 200 | fișa temei |
| Cereri concurente la capacitate insuficientă | minimum 20 | fișa temei |
| Durata unei rezervări temporare | `HOLD_TTL_SECONDS`: 300 implicit, 5–10 pentru testul de expirare | configurabil |
| Verificarea rezervărilor expirate | `EXPIRATION_SWEEP_MS`: 5000 | configurabil |
| Utilizatori și evenimente | 200 de conturi, 10 evenimente (unul cu 5 locuri) | propunere |

Seed-ul actual are 5 conturi `USER`. Testul de încărcare trebuie să își creeze conturile înainte de măsurare, ca hash-ul parolelor (bcrypt, cost 12) să nu fie măsurat împreună cu rezervările.

## 2. Amestecul de operații (propunere)

| Operație | Pondere | Tip |
|---|---:|---|
| `GET /api/events` (filtre, pagini) | 50% | citire |
| `GET /api/events/:id` | 20% | citire |
| `POST /api/events/:id/reservations` | 15% | scriere |
| `POST /api/reservations/:id/confirm` | 10% | 3 scrieri scurte + plată |
| `POST /api/reservations/:id/cancel` | 5% | 1–2 scrieri |

## 3. Niveluri de încărcare

| Nivel | Utilizatori simultani | Scop |
|---|---:|---|
| Redus | 5 | valori de referință |
| Nominal | 20 | cerința din fișă |
| Ridicat | 50 | căutarea limitei |

Fiecare nivel: 60 s, după 10 s de încălzire, pe o bază proaspăt populată și cu `PAYMENT_LATENCY_MS=100`.

## 4. Obiective (propunere, la nivelul nominal)

| Indicator | Obiectiv |
|---|---|
| p95 citiri | < 200 ms |
| p95 rezervare | < 500 ms |
| p95 confirmare, inclusiv plata simulată | < 1000 ms |
| Erori `5xx` | < 1% |
| Locuri alocate peste capacitate | 0, la orice nivel |

Un `409 SOLD_OUT` este răspunsul corect când nu mai sunt locuri, deci se numără separat, nu ca eroare.

## 5. Blocajul la care ne așteptăm

SQLite permite un singur scriitor, iar aplicația pune scrierile la rând (`withWriteTransaction`, [ADR 001](adr/001-concurrency.md)). Ne așteptăm ca p95 la rezervare și confirmare să crească primul, în timp ce citirile rămân rapide datorită modului WAL. Plata se face în afara tranzacției, deci nu ar trebui să blocheze celelalte scrieri.

O altă limită de urmărit: anularea unui eveniment modifică toate rezervările lui într-o singură tranzacție, timp în care celelalte scrieri așteaptă.

## 6. De completat în M3

- [ ] Script k6 sau Artillery pentru cele trei niveluri
- [ ] Mediul: procesor, memorie, sistem de operare, versiune Node.js
- [ ] Rezultate: cereri/s, p50, p95, rata erorilor, CPU, memorie
- [ ] Verificarea bazei de date după fiecare rulare (`seats_available = capacity - locuri ocupate`)
- [ ] Capacitatea susținută față de obiective și blocajul constatat
