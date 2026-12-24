# DeepWork

Your phone reminds you 30 minutes before everything on your schedule and every reminder, and
calls you 15 minutes before, with your schedule read out loud. Goals with a deadline become a
weekly rhythm of focus sessions that never overlap anything else in your week, and a voice
assistant understands English, Urdu and Roman Urdu.

| Part | Where | What |
| --- | --- | --- |
| Mobile app | `app/` | Expo SDK 58 (React Native 0.88, Expo Router, Reanimated). Android APK built on GitHub Actions. |
| Ringing engine | `app/modules/deepwork-call` | Native Android module (Kotlin): alarms, notifications and calls that need neither internet nor the open app. |
| API | `supabase/functions/api` | One Supabase Edge Function (Deno): accounts, schedule, voice assistant, what is said during a call. |
| Dispatcher | `supabase/functions/dispatcher` | Edge Function that wakes a phone through Firebase when one of its alarms is due, as a backup. |
| Database | `db/` | Supabase Postgres: schema, row-level security, the no-overlap constraint, the session generator, RPCs and the server's clock. |

## How it fits together

```
phone ── alarms on its own clock ──▶ notification 30 min before, call 15 min before
  │
  ├──HTTPS──▶ Edge Function `api` ──PostgREST (the user's own token, RLS)──▶ Supabase Postgres
  │                    ├─▶ Supabase Auth (a private account per phone, no sign-in screen)
  │                    ├─▶ Groq Whisper, AssemblyAI when it is unsure or busy (speech → text)
  │                    ├─▶ Groq / xAI (plan the change, strict JSON schema)
  │                    └─▶ ElevenLabs (spoken reply; without it the phone's own voice)
  │
  └◀─Firebase─ Edge Function `dispatcher` ◀─ pg_cron (only when an alarm of a phone is due)
```

* **The phone rings by itself.** The app works out every notification and call for the next days
  (`app/src/lib/plan.ts`) and hands them to the ringing engine, which sets them as Android alarm
  clocks: they come on time with the app closed, the phone locked, asleep or restarted, and
  without internet. The server's push is only a second chance.
* **Works offline.** The plan is kept on the phone. Starting, finishing, skipping and moving
  sessions works without internet; the changes are sent later with the time they really happened.
* **No double-booking, ever.** `calendar_blocks` has an `EXCLUDE USING gist` constraint per
  user over the block's time range. The generator, the app and the assistant all go through
  it; clashes come back as friendly 409s naming what is already there.
* **No sign-in screen.** On first use the app creates a private account for the phone (a random
  `@deepwork.invalid` address and password, kept in the phone's secure storage) and signs back in
  with it whenever the session runs out. Your plan is tied to the app on that phone; Settings ›
  Export keeps a copy, and Settings › Delete all my data removes everything.
* **Row-level security on every table.** The API uses no master key for user requests: it passes
  the user's own Supabase Auth token on to PostgREST, so Postgres itself decides what is visible.
* **The assistant never writes on its own.** It proposes a plan; the server resolves every
  action against your real data and checks every slot (also against the rest of the same
  request); you apply what you want in one transaction and can undo for 10 seconds.
* **Secrets stay on the server.** The APK contains only the public API URL. CI fails the
  build if anything that looks like a key shows up in the JavaScript bundle.

## Install the app

Open **[DeepWork.apk](https://github.com/soomroabdullah374-hub/Deepwork/releases/latest/download/DeepWork.apk)**
on your phone (Android 7 or newer) and allow installs from that source when asked. The link always
gives the newest version, and it replaces an older DeepWork. Then go through Settings › Phone setup
once, so that reminders and calls come on time.

**Updates.** From version 2.0 on, DeepWork looks for a newer version by itself, downloads it and
hands it to Android, which asks once before it puts it in place. From Android 12 on it can also
come without a question, at night on Wi-Fi: Settings › Phone setup › Updates by themselves. Your
plan, reminders and calls stay as they are.

## Keys and secrets

The keys live on the server only, never in the app. Each one can be an **Edge Function
secret** (Dashboard → Edge Functions → Secrets) or a **Vault** secret (Dashboard → Project
Settings → Vault, under the name in brackets); an Edge Function secret wins.

| Secret | Used for |
| --- | --- |
| `LLM_API_KEY` (`llm_api_key`) | Groq (`gsk_…`) or xAI (`xai-…`) key; the provider is picked from the prefix |
| `ASSEMBLYAI_API_KEY` (`assemblyai_api_key`) | the second ear: speech to text when Whisper is unsure or busy |
| `ELEVENLABS_API_KEY` (`elevenlabs_api_key`) | spoken replies |
| `FCM_SERVICE_ACCOUNT_JSON` (`fcm_service_account`) | Firebase service account for push |

Optional: `LLM_MODEL` (default `openai/gpt-oss-120b` on Groq), `LLM_FALLBACK_MODEL` (the models
that stand in for it, best first, with commas between them; default on Groq
`qwen/qwen3.8-27b,openai/gpt-oss-20b`; the last one also does the small jobs), `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID`,
`FCM_PROJECT_ID` (default: the service account's project). `GET /functions/v1/api/health` shows
what is configured.

**The free Groq plan is small.** Since December 2026 it allows each model 100 requests and 200,000
tokens a day (10 requests and 8,000 tokens a minute), for everybody who uses this server together.
One sentence for the assistant takes about 4,000 tokens. So the server asks as little as it can:
"start", "10 minutes later", "not today", "what is on my plan" and the other usual answers on a
call are understood without a model (`_shared/assistant/answers.ts`), and what was moved, saved or
taken is said without one (`lines.ts`). When the main model has no room, the next one answers, and
speech goes from Whisper to its quicker sister and then to AssemblyAI. With all of them used up
the assistant says when it can go on. Notifications, ringing and reading out the plan need no
model at all. For more people, move the Groq account to its paid plan; nothing else changes.

**Spoken replies.** ElevenLabs refuses free-plan keys that are used from a server
("detected_unusual_activity"), so with a free key the app speaks replies with the phone's
own voice instead (Urdu where the phone has an Urdu voice). A paid ElevenLabs plan brings
the ElevenLabs voice back without any change to the app.

**Roman Urdu.** Typed Roman Urdu, Urdu script and English are all understood. Whisper on Groq
listens first; Urdu that it takes for Hindi or another language is heard again as Urdu, and
where it is unsure, busy or hears nothing, AssemblyAI listens too and the surer of the two
counts. When the app language is Roman Urdu, replies are written in Roman letters and spoken
from Urdu script.

**Voice conversation.** Started by voice, the assistant keeps talking with you: it stops
recording when you pause, speaks its reply, and listens again for the answer to its
question, another time for a clash, or "yes" / "no" to save ("haan", "theek hai kar do",
"nahi rehne do" and Urdu script work too), then "anything else?" until you say no or tap ✕.
Any tap takes over from the voice, and nothing is saved without a yes or a tap on Apply.

**Notifications and calls.** Everything on the schedule and every reminder gets a notification
30 minutes before and a call 15 minutes before; no goal is needed. Settings changes the usual
times, and each session, class or reminder can have its own. The phone rings like an incoming
call, over the lock screen and without a phone number. An unanswered call leaves a "Missed call"
note and rings once more after 5 minutes. Answering opens a live conversation in Roman Urdu or
English (`POST /call/turn`): it says what is due and what else is on the schedule, and saves what
you agree to: start now, later, another time, skip, or anything else. "Call me at 5" and "call me
every morning and tell me my schedule" work too. The Phone setup page (Settings) checks every
Android permission a call needs, opens the right settings page for the phone's maker, and has a
test notification and a test call.

**Typing.** Lengths and times can be typed as well as picked: "1h 40m", "dedh ghanta",
"8:30 pm", "raat 8 baje", "saade 8". Sessions last 10 minutes to 8 hours and commitments 5
minutes to 24 hours; an end time sets the length, and overnight ends say "next day". A
goal can start on a later day: its sessions run from that day to the deadline.

## How a reminder reaches you

1. The app turns the plan into a list of alarms (up to 14 days) and gives it to the ringing engine.
2. The engine arms the nearest 250 of them. Everything that must be on time is an Android alarm
   clock, which also leaves deep sleep; after a restart or an update of the app it arms them again.
3. At its time the engine shows the notification or rings. A call is a foreground service with a
   full-screen page; without the permission for that it rings as a banner. It waits while you are
   on another call, and never rings twice for the same thing.
4. The app also tells the server the times (not the names). `pg_cron` looks every minute whether
   one is due and lets the dispatcher wake that phone through Firebase, in case the phone's maker
   stopped the alarm.
5. The engine writes down what every alarm did ("rang", "answered", "missed", "blocked"). Settings
   and Phone setup show it, so a call that did not come can be explained.

`app/google-services.json` holds the Firebase app's public identifiers.

## Develop

```bash
# database tests (local Postgres 16)
scripts/test-db-local.sh

# Edge Functions: type-check, lint, unit tests
cd supabase/functions && deno check api/index.ts dispatcher/index.ts && deno lint && deno test --allow-env tests/

# app: type-check and unit tests
cd app && npm ci && npx tsc --noEmit && npx jest

# ringing engine: tests on a simulated Android (after npx expo prebuild)
cd app/android && ./gradlew :deepwork-call:testReleaseUnitTest
```

**Virtual phones.** A commit message with `[phone]` builds the app and tries it on emulators with
Android 10 to 15 (`.github/workflows/phone-test.yml`, `scripts/phone`): it presses the real
buttons, closes the app, locks the phone, puts it to sleep, cuts the internet, and waits for the
real notifications and calls. `[phone: usual, restart]` runs only those parts.

The end-to-end check of the deployed API is `supabase/tests/e2e.sql` (run it in the Supabase
SQL editor); `supabase/tests/talk.sql` holds whole conversations and calls. The assistant's exam
(72 things people say, some of them right after another) is `supabase/tests/assistant_eval.sql`,
run the same way; it calls `POST /assistant/eval` with the project's cron secret from Vault and
answers with the pass count and the failures. Name the cases: each one costs one or two of the
model's requests of the day. `"stand_in": 1` (or 2) examines a model that stands in for the main one,
`{"calls": [1, 2]}` what it makes of sentences on a call (`_shared/assistant/call_eval.ts`).
`POST /assistant/voice-check` (same secret) runs speech → text → plan → speech with the real
providers, using the clips in `supabase/tests/audio` or ElevenLabs.

Deploy the functions from a checkout with the Supabase CLI:

```bash
supabase functions deploy api --no-verify-jwt
supabase functions deploy dispatcher --no-verify-jwt
```

For a new project run `db/schema.sql`, `db/functions.sql`, `db/api.sql`, `db/grants.sql` and
`db/cron.sql`, in this order (put your project's address into `cron.sql`, and run it by itself, a
minute after the others: its first lines say why).

## Publish a new version

1. Raise `version` and `android.versionCode` in `app/app.json`. A phone only takes a higher code.
2. Add a section for it to `CHANGELOG.md`. Its points appear in the app under "What's new" and on
   the release page.
3. Push with `[apk]` in the commit message, or start the workflow "Android APK" by hand.

`.github/workflows/android.yml` then runs all tests, builds the app, makes sure that phones take it
as an update, and publishes `DeepWork.apk` together with `latest.json`. That small file names the
newest version, its size and its SHA-256; every installed app looks at it a few times a day
(`app/src/lib/update.ts`, `Updates.kt`). A push that touches `app/` without `[apk]` runs the same
tests and build and publishes nothing.

**The signature.** Android only updates an app with one that is signed with the same key. Without a
keystore of its own the app is signed with the debug key of the React Native template. That key is
public, so what protects an update is the download: HTTPS, this repository and the SHA-256. A
private key goes into the repository secrets `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Phones that already
have the app need a key rotation for that (`apksigner rotate`), and `CERTIFICATE` in the workflow
has to change with it.
