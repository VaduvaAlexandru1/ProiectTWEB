# Cerințe — Rezervări și bilete la evenimente

Tema 3, pachetele `CON` și `AUD`. Schema, API-ul și mașina de stări sunt în [`architecture.md`](architecture.md).

## 1. Roluri

| Rol | Cum se obține | Ce poate face | Ce nu poate face |
|---|---|---|---|
| Vizitator | fără cont | vede evenimentele publicate, caută, își face cont | rezervă |
| `USER` | înregistrare | rezervă, plătește, anulează; își vede rezervările și biletele | vede sau modifică datele altui utilizator; administrează evenimente |
| `ORGANIZER` | seed / administrare | creează, modifică, publică și anulează **evenimentele lui** | modifică evenimentele altui organizator; rezervă |
| `ADMIN` | seed / administrare | administrează orice eveniment; vede și anulează orice rezervare; consultă auditul | plătește în numele unui utilizator; modifică auditul |

Înregistrarea publică produce întotdeauna un cont `USER`, chiar dacă cererea conține alt rol.

## 2. Cazuri de utilizare

| ID | Actor | Caz |
|---|---|---|
| UC1 | oricine | Caută evenimente: filtrare după text, locație și dată, ordonare, paginare |
| UC2 | `ORGANIZER`, `ADMIN` | Creează un eveniment (ciornă), îl modifică, îl publică |
| UC3 | `USER` | Rezervă temporar 1–10 locuri |
| UC4 | `USER` | Confirmă rezervarea prin plată și primește biletele |
| UC5 | `USER`, `ADMIN` | Anulează o rezervare |
| UC6 | `ORGANIZER`, `ADMIN` | Anulează un eveniment |
| UC7 | sistem | Expiră rezervările neconfirmate la timp și lămurește plățile fără rezultat |
| UC8 | `ADMIN` | Consultă auditul și istoricul unui bilet |

## 3. Fluxuri și criterii de acceptare

### F1 — Publicarea unui eveniment (UC2, UC1)

1. Organizatorul creează evenimentul, care pornește ca `DRAFT`.
2. Îl corectează și îl publică.
3. Evenimentul apare în lista publică.

Criterii de acceptare:

- O ciornă este vizibilă doar organizatorului ei și administratorilor; ceilalți primesc `404`.
- Capacitate sub 1, preț negativ, dată din trecut sau câmpuri necunoscute → `400`, fără modificări în baza de date.
- Un `USER` primește `403` la creare, iar un alt organizator `403` la modificarea unui eveniment publicat.
- Capacitatea nu poate coborî sub numărul locurilor deja rezervate → `409 CAPACITY_TOO_LOW`.
- Prețul nu se mai poate schimba după publicare → `409 PRICE_LOCKED`.

### F2 — Rezervare, plată, bilet (UC3, UC4)

1. Utilizatorul rezervă locuri; rezervarea este `HELD` și expiră după `HOLD_TTL_SECONDS`.
2. Confirmă rezervarea, iar sistemul cere plata.
3. Rezervarea devine `CONFIRMED` și se emite câte un bilet pentru fiecare loc.

Criterii de acceptare:

- Dacă nu sunt destule locuri → `409 SOLD_OUT`, iar numărul de locuri libere rămâne neschimbat.
- Aceeași cerere retrimisă cu același `Idempotency-Key` întoarce aceeași rezervare.
- Plată refuzată → `402`; furnizor indisponibil → `502`; fără răspuns la timp → `504`. În toate cazurile rezervarea rămâne `HELD` și se poate reîncerca, fără risc de dublă încasare.
- Confirmare după termen → `409 RESERVATION_EXPIRED`, locurile se eliberează și nu se emit bilete.

### F3 — Anularea unei rezervări (UC5)

1. Utilizatorul anulează o rezervare `HELD` sau `CONFIRMED`.
2. Locurile redevin disponibile, biletele devin `CANCELLED`, iar plata se returnează.

Criterii de acceptare:

- A doua anulare → `409`; locurile se eliberează o singură dată.
- Rezervarea altui utilizator → `404`.
- Dacă furnizorul de plăți este căzut, anularea reușește, iar returnarea banilor se reia automat.

### F4 — Anularea unui eveniment (UC6)

1. Organizatorul anulează evenimentul.
2. Toate rezervările active și biletele lor se anulează în aceeași tranzacție, apoi se returnează plățile.

Criterii de acceptare:

- Nu rămâne niciun bilet `VALID` și nu se mai pot face rezervări.
- O plată aflată în curs în momentul anulării este returnată și nu produce bilet.
- Un eveniment început nu mai poate fi anulat → `409 EVENT_STARTED`.

## 4. Reguli care trebuie să fie mereu adevărate

| Regulă | Verificată în |
|---|---|
| Locurile rezervate și vândute nu depășesc capacitatea | `concurrency.test.js`, `events.test.js` |
| O rezervare iese din `HELD` o singură dată: expiră **sau** se confirmă | `concurrency.test.js` |
| O rezervare confirmată are exact `quantity` bilete | `concurrency.test.js`, `reservations.test.js` |
| O rezervare are cel mult o plată și este încasată o singură dată | `payments.test.js` |
| Nu se păstrează bani pentru o rezervare expirată sau anulată | `payments.test.js` |
| Schimbările critice se scriu în audit în aceeași tranzacție | `reservations.test.js`, `events.test.js`, `payments.test.js` |

Testele se află în `server/tests/integration/`.

## 5. În afara domeniului

- Locuri numerotate și coduri QR (extensie opțională); se lucrează cu număr de locuri.
- Plăți reale; se folosește un simulator local.
- Ștergerea evenimentelor; se anulează, ca să rămână istoricul.
