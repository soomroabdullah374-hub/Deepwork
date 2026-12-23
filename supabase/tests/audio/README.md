Synthetic test recordings (AAC 16 kHz mono, like the app records) for `POST /assistant/voice-check`,
the reminder-call test (`../call_voice_e2e.sql`) and the virtual phones (`scripts/phone`). The Urdu
ones are spoken by the Piper voice `ur_PK-fasih-medium` (MIT), the English ones by espeak-ng;
`…_room` is the same clip as a phone on the table hears it: quieter, with an echo and noise.

| File | Says |
| --- | --- |
| `gym_ur.m4a`, `gym_ur_room.m4a` | کل شام سات بجے جم شامل کر دو (kal shaam 7 baje gym add kar do) |
| `move_ur.m4a`, `move_ur_room.m4a` | پیر والا پورٹ فولیو سیشن، جمعرات کو آٹھ بجے کر دو (Monday's portfolio session to Thursday at 8) |
| `remind_ur.m4a`, `remind_ur_room.m4a` | مجھے پانچ بجے امی کو فون کرنے کی یاد دلانا (remind me at 5 to phone Ammi) |
| `class_ur.m4a`, `class_ur_room.m4a` | ہر منگل اور جمعرات کو صبح نو بجے ڈیڑھ گھنٹے کی کلاس لکھ لو (class every Tuesday and Thursday at 9, an hour and a half) |
| `today_ur.m4a` | آج کا شیڈول بتاؤ (tell me today's schedule) |
| `call_later_ur.m4a` | دس منٹ بعد کروں گا (das minute baad karunga) |
| `move_en.m4a` | Move Monday's portfolio session to Thursday at eight |
| `call_later_en.m4a` | Can we do it ten minutes later? |
| `call_silence.m4a` | 2.5 seconds of silence |
