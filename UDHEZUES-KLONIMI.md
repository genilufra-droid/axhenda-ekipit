# Udhëzues i plotë i KLONIMIT në një sistem tjetër 🖥️➡️🖥️

Ky dokument shpjegon **çfarë kodi përbën Axhenda Online + Asistentin me Avatar** dhe
**si ta ngresh identik në një sistem/projekt tjetër** (Supabase tjetër, host tjetër).

> Testet lokale: `TZ=Europe/Tirane node --test tests/*.test.cjs` (Node ≥ 22, pa asnjë `npm install`).

---

## 1. Çfarë përbën sistemin (harta e skedarëve)

### Frontend — pa build, pa framework (HTML + JS i pastër)
| Skedari | Çfarë bën |
|---|---|
| `index.html` | I gjithë aplikacioni (SPA): login/rolet, detyra, chat si WhatsApp, tab-i SMS, cilësimet, modal-i «Kam harruar password-in», dhe **Asistenti me Avatar** (blloku `/* TASK ASSISTANT:` … `/* ADD TASK */`). |
| `avatar-assistant.js` | Logjika e Asistentes: përshëndetje me emër, komanda me zë në shqip, `Lexim/Pranim/Përfundim/Raportim`, dritarja e konfirmimit, TTS/STT përmes Edge Functions. |
| `voice-dictation.js` | Diktimi live: `SpeechRecognition` + `MediaRecorder` + VAD (zbulim heshtjeje 3s), bashkim fjalësh, fallback lokal. |
| `task-assistant.js` | Analiza **lokale** e detyrës (kur AI s'përgjigjet): nxjerr titull/përgjegjës/afat/prioritet nga teksti shqip. |
| `assets/avatar/*.png` | Shtresat e avatarit (koka, trupi, sytë që mbyllen, goja që flet) — dizajni sipas `prompt-avatar-design.pdf`. |
| `avatar-design.html` | Referencë vizuale e dritares së avatarit. |
| Libraritë nga CDN | `@supabase/supabase-js` (Auth + Postgres + Realtime), fontet Google. |

### Cloud — Supabase (projekt aktual: `ruwxxypntyhxdwegkmkl`)
| Pjesa | Roli |
|---|---|
| **Auth** | Login me email/fjalëkalim, role `owner` / `employee`. |
| **Postgres** | Tabela: `axhenda` (dhoma e ekipit), `chat_messages`, `user_presence`, `punonjesit`, `settings`, `profiles`, `password_reset_tokens`. Skema e plotë: **`supabase-setup.sql`** (tani i përfshin të gjitha + trigger-in e profilit). |
| **Realtime** | Kanali `axhenda-live-<kodi-ekipit>` → çdo ndryshim shkon te të gjithë menjëherë. |
| **Edge Functions (Deno)** | Shih tabelën në seksionin 3. |

### Edge Functions në këtë repo (`supabase/functions/<slug>/index.ts`)
| Slug | Puna | `verify_jwt` kur e deploy-on |
|---|---|---|
| `assistant-speak` | **Zëri i Asistentes (TTS)** — Gemini TTS me zinxhir modelesh fallback, kthen WAV. | `false` |
| `transcribe-task` | **Veshi i Asistentes (STT)** — Groq Whisper `whisper-large-v3` me kontekst emrash shqip. | `false` |
| `request-password-reset` | Dërgon kodin 6-shifror me SMS (TextBee) ose Email (Brevo→Resend). | `false` |
| `confirm-password-reset` | Verifikon kodin (5 tentativa max) dhe ndryshon fjalëkalimin. | `false` |
| `check-messaging` | Diagnostikë lexim-vetëm: sekretet, gateway TextBee, dërgues Brevo, domain Resend. | `false` |
| `sms` | Proxy SMS për tab-in «SMS» (TextBee v1 me deviceId). | `true` |
| `notify-task` | Njoftim 3-kanalësh (Chat + SMS + Email) për detyrën e re. | `true` |
| `create-employee` | Krijon punonjës (Auth user + profil + email njoftimi). | `true` |
| `send-sms` | Versioni i vjetër i proxy-t SMS (mbahet për prapavijë). | `true` |

> Në projektin aktual LIVE ekzistojnë edhe funksione shtesë që **nuk** janë në repo
> (`update-my-password`, `update-employee`, `owner-reset-employee`, `reset-all`,
> `delete-employee`, `remind-unfinished-tasks`, `daily-priority-report`,
> `get-turn-config`, `voice-call-queue`, `live-token`). Nëse të duhen në sistemin e ri,
> kopjoji nga Dashboard → Edge Functions → funksioni → kodi, ose kërjoma mua t'i vendos në repo.

### Inteligjenca dhe shërbimet e jashtme
| Shërbimi | Përdorimi | Sekreti |
|---|---|---|
| Google Gemini (`generativelanguage.googleapis.com`) | TTS i avatarit (`gemini-3.8-flash-tts` etj., me fallback) + LLM | `GEMINI_API_KEY`, opsional `GEMINI_TTS_MODEL` |
| Groq (`api.groq.com`) | STT Whisper + LLM (`gpt-oss-120b` / `gpt-oss-20b`) | `GROQ_API_KEY` |
| TextBee v1 (`api.textbee.dev`) | SMS reale përmes telefonit tënd Android (gateway) | `TEXTBEE_API_KEY`, `TEXTBEE_DEVICE_ID` |
| Brevo (`api.brevo.com`) | Email kryesor (dërgues i verifikuar) | `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` |
| Resend (`api.resend.com`) | Rezervë email-i (kërkon domain të verifikuar) | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO` |
| Twilio (`api.twilio.com`) | Vetëm te `send-sms` i vjetër — opsionale | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` |

---

## 2. Sekretet që duhen në sistemin e RI

Te projekti i ri Supabase: **Edge Functions → Secrets → New secret**:

```
SUPABASE_URL                = URL e projektit të RI (vendoset edhe automatikisht)
SUPABASE_SERVICE_ROLE_KEY   = service_role key i projektit të RI (KURRË nuk shkon në frontend!)
TEXTBEE_API_KEY             = textbee.dev → API Keys
TEXTBEE_DEVICE_ID           = textbee.dev → Gateway → Device ID (telefoni Android)
BREVO_API_KEY               = brevo.com → SMTP & API → API key v3
BREVO_SENDER_EMAIL          = adresa e VERIFIKUAR te Brevo → Senders & Domains
GEMINI_API_KEY              = aistudio.google.com → Get API key
GROQ_API_KEY                = console.groq.com → API Keys
RESEND_API_KEY              = (opsionale) resend.com → API Keys
RESEND_FROM_EMAIL           = (opsionale) "Axhenda Online <noreply@domaini-yt>"
RESEND_REPLY_TO             = (opsionale) email përgjigjeje
```

---

## 3. Hapat për ta ngritur në sistemin tjetër

### A. Merr kodin
```bash
git clone https://github.com/genilufra-droid/axhenda-ekipit.git
cd axhenda-ekipit
```
(Ose nga GitHub: **Code → Download ZIP** — të njëjtat skedare.)

### B. Krijo projektin e ri Supabase dhe skemën
1. `supabase.com` → **New project**.
2. **SQL Editor → New query** → kopjo **gjithë `supabase-setup.sql`** → **Run**.
   (Krijon: `axhenda`, `chat_messages`, `user_presence`, `punonjesit`, `settings`,
   `profiles`, `password_reset_tokens` + Realtime + trigger-in e profilit automatik.)

### C. Vendos sekretet (seksioni 2) dhe deploy-o Edge Functions
Për **çdo** dosje te `supabase/functions/`:
1. Dashboard → **Edge Functions → Create a new function**.
2. **Slug** = emri i dosjes (p.sh. `assistant-speak`).
3. **Verify JWT** = vlera e tabelës në seksionin 1 (`false` për ato të listuara).
4. Fshij kodin shembull → ngjit përmbajtjen e `supabase/functions/<slug>/index.ts` → **Deploy**.

### D. Lidh frontend-in me projektin e RI
Te `index.html` (rreth rreshtit 1289) ndrysho bllokun `CLOUD_DEFAULT`:
```js
const CLOUD_DEFAULT = {
  url:  'https://PROJEKTI-RI.supabase.co',
  key:  'ANON-KEY-I-PROJEKTIT-RI',
  room: 'ekipi-im-2026'   // ose çdo kod tjetër ekipi
};
```
(Ose pa prekur kodin: butoni **☁️** në aplikacion → vendos URL + anon key + Kod ekipi.)

### E. Krijo Pronarin (Owner)
1. Dashboard → **Authentication → Users → Add user** (email + fjalëkalim, confirmado).
2. SQL Editor:
```sql
update public.profiles
   set role = 'owner', display_name = 'Emri Mbiemri'
 where id = 'UUID-I-PËRDORUESIT';
```

### F. Publiko frontend-in
- **GitHub Pages:** repo publike → ngarko skedarët → *Settings → Pages → main / (root)*.
- Ose çdo host statik (Netlify, Cloudflare Pages, server yt). **Duhet HTTPS** që mikrofoni të punojë.

### G. Verifiko
```bash
TZ=Europe/Tirane node --test tests/*.test.cjs     # të gjitha testet lokale
```
Pastaj në shfletues:
```
https://PROJEKTI-RI.supabase.co/functions/v1/check-messaging
```
→ raporti tregon nëse SMS/Email janë konfiguruar si duhet në sistemin e ri.

---

## 4. Kujdes kur klnon
- **Telefoni-gateway TextBee** është fizik: i njëjti telefon shërben edhe për sistemin e ri
  (ndryshon vetëm `TEXTBEE_DEVICE_ID` nëse krijon pajisje tjetër).
- **Brevo:** dërguesi duhet i verifikuar edhe në llogarinë e re; pa të, email-i kthen `400`.
- **Resend** pa domain të verifikuar dërgon VETËM te email-i i pronarit të llogarisë.
- `SUPABASE_SERVICE_ROLE_KEY` mbaje **vetëm në server/Edge Functions** — kurrë në `index.html`.
- Të dhënat (detyra, chat, punonjës) **nuk** kalojnë vetë: eksportoji me *Table Editor → Export CSV*
  ose me `pg_dump` dhe importoji në projektin e ri.
