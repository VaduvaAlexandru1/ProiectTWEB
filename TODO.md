# TODO — Rezervări și bilete la evenimente (CON + AUD)

**Echipa:** Văduva Alexandru, Radu Cosmin, Tudor Sebastian

## M1 — Analiză/design
- [x] Repo Git comun creat
- [x] Echipă stabilită (Văduva Alexandru, Radu Cosmin, Tudor Sebastian)
- [x] `docs/requirements.md`: actori/roluri (User, Organizer/Admin), cazuri de utilizare, ≥3 fluxuri cu criterii de acceptare
- [x] Invariante: un loc ≠ 2 bilete valabile; expirare vs confirmare fără duplicat; schimbări critice auditate
- [x] Mașina de stări rezervare (ex. `HELD → CONFIRMED / EXPIRED / CANCELLED`) + stări bilet
- [x] Schemă DB (Event, Seat/Capacity, Reservation, Ticket, User, AuditLog) cu constrângeri
- [x] Listă endpointuri REST (API)
- [x] `docs/architecture.md` — schiță arhitectură
- [x] Alternative CON (tranzacții, UNIQUE, UPDATE atomic, limite SQLite) — `docs/adr/001-concurrency.md`
- [x] Alternative AUD (tabel tranzacțional, hook-uri, imutabilitate) — `docs/adr/002-audit.md`
- [x] Profil de sarcină (200 rezervări, 20 cereri concurente, expirare configurabilă)
- [x] Plan teste (`docs/testing.md`)
- [ ] Schelet executabil: Express + Sequelize/SQLite + React/Vite (JS/ESM, fără TS)

## M2 — Backend/teste
- [x] Autentificare (parole hash-uite) + autorizare pe server (per operație și per obiect)
- [x] CRUD evenimente/capacități (organizator/admin) — fără ștergere: evenimentele se anulează, ca să rămână istoricul
- [x] Rezervare temporară, expirare automată, confirmare, anulare, emitere bilet
- [x] Validare server + răspunsuri de eroare coerente
- [x] Filtrare, ordonare, paginare (ex. evenimente)
- [x] Integrare API extern / simulator (ex. plată simulată) cu contract clar
- [x] Securitate de bază: `.env`, CORS, politică cookie/token, fără date sensibile în loguri
- [x] **CON:** invariante protejate în DB/tranzacții
- [x] **AUD:** tabel audit (actor, timp, obiect, acțiune, rezultat), needitabil de useri obișnuiți
- [x] Teste unitare (reguli business)
- [x] Teste integrare (API + DB)
- [x] Teste negative (validare, permisiuni)
- [x] Raport coverage inițial
- [x] Primul scenariu de pachet demonstrabil

## M3 — Livrare finală
- [ ] SPA React responsivă, cu stări loading/error
- [ ] ≥1 test E2E automatizat (Playwright/Cypress)
- [x] **Test CON:** ≥20 cereri simultane la capacitate insuficientă → fără supraalocare (răspunsuri + stare DB)
- [x] **Test CON:** cursa expirare vs confirmare
- [x] **Test AUD:** reconstituire completă istoric bilet
- [x] **Test AUD:** user obișnuit nu poate modifica logul
- [ ] Coverage backend ≥70% statement / ≥60% branch + excluderi + raport lacune/riscuri
- [ ] Load test (k6/Artillery) pe 3 niveluri: throughput, p50/p95, erori, CPU/RAM, mediu → `docs/capacity.md`
- [x] ADR-uri în `docs/adr/` pentru CON și AUD
- [ ] `docs/packages/` — documentare pachete
- [x] `docs/ai-usage.md`: rezumat AI + câte un caz tehnic per student
  - [x] Văduva Alexandru
  - [x] Radu Cosmin
  - [x] Tudor Sebastian
- [ ] `README.md` (instalare, seed, rulare, teste, coverage, load test, build producție)
- [x] `.env.example` fără chei, lockfile, seed sintetic
- [ ] Commit-uri incrementale, contribuții atribuibile per membru
- [ ] Pregătire demo — fiecare membru își explică codul și testele

## Opțional
- [ ] Locuri numerotate / coduri QR validate local
