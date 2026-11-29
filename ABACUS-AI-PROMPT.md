# ABACUS AI — CLONE BRIEF: "Axhenda Online" + Avatar Voice Assistant (Albanian)

You are receiving a ZIP with a COMPLETE, WORKING system. Your job: clone/deploy it
on a fresh environment EXACTLY as specified, without redesigning anything.

## 0. Mission
Deploy "Axhenda Online" — a zero-build Albanian team-agenda SPA with:
real-time tasks/chat (Supabase), an Albanian **voice Avatar Assistant** (TTS+STT),
SMS via an Android TextBee gateway, email via Brevo (Resend fallback), and a
6-digit password-reset flow (SMS or email).

## 1. ZIP inventory (do not rename anything)
- `index.html` — the ENTIRE frontend SPA (auth/roles, tasks, WhatsApp-like chat,
  SMS tab, settings, "Kam harruar password-in" 2-step modal, Avatar Assistant UI).
  The Avatar Assistant UI lives in the slice between the markers
  `/* TASK ASSISTANT:` and `/* ADD TASK */` — treat it as protected.
- `avatar-assistant.js` — assistant logic: Albanian greeting with the logged-in
  user's name, voice commands (Lexim/Pranim/Përfundim/Raportim), confirm-before-save.
- `voice-dictation.js` — live dictation: SpeechRecognition + MediaRecorder + 3s VAD,
  word-merge logic, local fallback when server STT is unavailable.
- `task-assistant.js` — LOCAL Albanian task parsing fallback (title/assignee/due/priority).
- `assets/avatar/*.png` — avatar layers (head, cutout, blink, speak). Visual design is
  frozen by `prompt-avatar-design.pdf`; do NOT restyle the avatar window.
- `avatar-design.html`, `assistant-avatar.jpg` — design references.
- `supabase-setup.sql` — FULL database schema (idempotent): tables `axhenda`,
  `chat_messages` (+file columns, read receipts), `user_presence`, `punonjesit`,
  `settings`, `profiles`, `password_reset_tokens`; RLS policies; Realtime
  publication; private storage bucket `chat-files`; trigger `on_auth_user_created`
  (auto profile, `ON CONFLICT DO NOTHING`).
- `supabase/functions/<slug>/index.ts` — Deno Edge Functions (list in §4).
- `tests/*.test.cjs` — Node built-in test suite (no npm install needed).
- `UDHEZUES-KLONIMI.md`, `UDHEZUES-FALAS.md`, `README.md` — Albanian manuals.

## 2. Stack
- Frontend: plain HTML/CSS/JS, NO build step, NO framework. CDN: `@supabase/supabase-js`, Google Fonts.
- Backend: Supabase (Auth, Postgres, Realtime, Storage, Edge Functions = Deno).
- AI/voice: Google Gemini (TTS + LLM), Groq (Whisper STT + LLM).
- SMS: TextBee v1 (`/api/v1/gateway/devices/{deviceId}/send-sms`) via Android phone gateway.
- Email: Brevo primary (verified sender), Resend fallback (verified domain).
- Hosting: any static HTTPS host (GitHub Pages today). HTTPS is REQUIRED (microphone).

## 3. Deploy steps (exact order)
1. Create a new Supabase project. In SQL Editor run ALL of `supabase-setup.sql`.
2. Set Edge Function secrets (Supabase → Edge Functions → Secrets):
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (server-side ONLY, never in frontend)
   - `TEXTBEE_API_KEY`, `TEXTBEE_DEVICE_ID`
   - `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` (a sender VERIFIED in Brevo)
   - `GEMINI_API_KEY`, `GROQ_API_KEY`
   - optional: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`,
     `GEMINI_TTS_MODEL`, `TWILIO_*` (legacy `send-sms` only)
3. Deploy every folder in `supabase/functions/` as an Edge Function whose slug
   equals the folder name, pasting its `index.ts`, with `verify_jwt` per §4.
4. Point the frontend at the new project: edit `CLOUD_DEFAULT` in `index.html`
   (~line 1289): `url`, `key` (anon), `room` (team code). Alternatively use the in-app
   ☁️ button (URL + anon key + team code) without touching code.
5. Create the Owner: Auth → Add user; then SQL:
   `update public.profiles set role='owner', display_name='<Emri>' where id='<uuid>';`
6. Host the static files over HTTPS (GitHub Pages: branch main, root `/`).
7. Verify: run `TZ=Europe/Tirane node --test tests/*.test.cjs` (all must pass), then
   open `https://<ref>.supabase.co/functions/v1/check-messaging` — its `perfundimi`
   array must contain no ❌ lines (it self-checks TextBee gateway online state,
   Brevo verified sender, Resend verified domain; secrets are masked).

## 4. Edge Functions and verify_jwt
| slug | purpose | verify_jwt |
|---|---|---|
| `assistant-speak` | Avatar TTS (Gemini TTS chain → WAV) | false |
| `transcribe-task` | STT: Groq `whisper-large-v3` with Albanian name context | false |
| `request-password-reset` | sends 6-digit code via SMS(TextBee)/Email(Brevo→Resend), 30s cooldown | false |
| `confirm-password-reset` | verifies code (max 5 attempts), sets new password | false |
| `check-messaging` | read-only diagnostics; supports `?test_sms=` / `?test_email=` | false |
| `sms` | SMS proxy for the SMS tab (TextBee v1 with deviceId) | true |
| `notify-task` | 3-channel notification (chat + SMS + email) for new tasks | true |
| `create-employee` | creates employee auth user + profile + notification email | true |
| `send-sms` | legacy SMS proxy (kept for backwards compatibility) | true |

Provider auto-recovery already implemented (do not remove): if Brevo rejects an
unverified sender, the function queries `GET /v3/senders` and retries with the
account's verified sender; if Resend rejects, it queries `GET /domains` and retries
with `noreply@<verified-domain>`.

## 5. Invariants — DO NOT BREAK
- All user-facing strings stay in **Albanian**.
- Avatar window visuals must match `prompt-avatar-design.pdf` (layers, blink/speak animation).
- The assistant must greet with the ACTUAL logged-in user's name (never hardcoded).
- `#toast` must stay visible on the login screen; the reset modal
  `#resetPasswordOverlay` must remain openable while `body.auth-lock` is set
  (`.auth-lock>.overlay:not(#resetPasswordOverlay){display:none!important}`).
- Never use blocking `window.prompt()` for password reset — the 2-step modal only.
- Keep the protected slice markers in `index.html`; after ANY edit run the test suite
  (`tests/markup.test.cjs` asserts every `$('#id')` in that slice exists).
- Employees see only their allowed actions; owner-only actions stay owner-only.

## 6. Tests & acceptance checklist
- `TZ=Europe/Tirane node --test tests/*.test.cjs` → 0 failures.
- Login as owner → greeting speaks Albanian with the user's name (TTS WAV plays).
- Voice dictation writes spoken Albanian into the task title; draft requires confirmation.
- Create task → assignee gets chat + SMS + email notification (per available contacts).
- "Kam harruar password-in" → code arrives by SMS and/or email; wrong code 5× locks token.
- Chat 1:1 shows read receipts/typing/online dots; file upload uses bucket `chat-files`.
- `check-messaging` reports gateway ONLINE and sender verified.

## 7. Known extras NOT in this ZIP
The production Supabase project also hosts optional functions absent from the repo:
`update-my-password`, `update-employee`, `owner-reset-employee`, `reset-all`,
`delete-employee`, `remind-unfinished-tasks`, `daily-priority-report`,
`get-turn-config`, `voice-call-queue`, `live-token`. Clone them from the old
project's dashboard if the target environment needs them; the core system works without them.
