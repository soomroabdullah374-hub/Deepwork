// What people say on nearly every call, understood without the language model: start, ten
// minutes later, not today, done, what is on my plan, yes, no, okay, bye; in English, in Roman
// Urdu and in Urdu script (how a call writes down Urdu). The provider allows a hundred requests
// a day for everybody together, and an answer that needs none also comes a second sooner.
// Only when every word of the sentence is known and fits: a time, a name, a "but" or anything
// more goes to the model.

import type { AppState, Block } from '../state.ts';
import { addDays, localDate, localTime, minutesBetween } from '../time.ts';
import type { CallAction, CallLine, CallReply, CallSubject } from './call.ts';
import type { Question } from './questions.ts';
import { plain } from './quick.ts';
import { capital, inLanguage, sayLength, sayTime, urduNumber } from './saying.ts';
import { URDU_SCRIPT } from './script.ts';

// ───────────────────────── what was asked

/** The questions at the end of what a call says: they give a plain "yes" or "no" its meaning. `app`: the phone's own words (app/src/lib/say.ts). */
export const QUESTIONS = {
  ready: { app: true, words: ['Are you ready?', 'Aap tayyar hain?', 'آپ تیار ہیں؟'] },
  start: { app: true, words: ['Shall we start?', 'Shuru karein?', 'شروع کریں؟'] },
  change: { app: true, words: ['Anything to change?', 'Kuch badalna hai?', 'کچھ بدلنا ہے؟'] },
  changeDay: { app: true, words: ['Would you like to change anything?', 'Is mein kuch badalna hai?', 'اس میں کچھ بدلنا ہے؟'] },
  add: { app: true, words: ['Shall we add something?', 'Kuch rakhna hai?', 'کچھ رکھنا ہے؟'] },
  again: { app: true, words: ['Shall I remind you again later?', 'Baad mein dobara yaad dilana hai?', 'بعد میں دوبارہ یاد دلانا ہے؟'] },
  // the end of a test call's first words: "Now say something, for example: …"
  test: { app: true, words: ['what is on my plan today?', 'mera aaj ka plan kya hai?', 'میرا آج کا پلان کیا ہے؟'] },
  // it heard nothing, or the server had trouble: the question before is still open
  hello: { app: true, words: ['Hello? Can you hear me?', 'Hello? Aap sun rahe hain?', 'ہیلو؟ آپ سن رہے ہیں؟'] },
  repeat: { app: true, words: ['Could you say it again?', 'Dobara bolein?', 'دوبارہ بولیں؟'] },
  // said in here: they need a moment, and then answer
  wait: { app: false, words: ['Okay, take your time.', 'Theek hai, aaram se.', 'ٹھیک ہے، آرام سے۔'] },
  // asked in here
  later: { app: false, words: ['How many minutes later? Or shall we leave it for today?', 'Kitne minute baad? Ya aaj rehne dein?', 'کتنے منٹ بعد؟ یا آج رہنے دیں؟'] },
  minutes: { app: false, words: ['In how many minutes?', 'Kitne minute baad?', 'کتنے منٹ بعد؟'] },
  // the agent's
  more: { app: false, words: ['Anything else?', 'Aur kuch?', 'اور کچھ؟'] },
} satisfies Record<string, { app: boolean; words: Question }>;
type Asked = keyof typeof QUESTIONS;

const MORE = /\b(?:anything else|aur kuch|kuch aur)(?: [a-z' ]{1,24})?\?$/i;

interface LastQuestion {
  /** Null: something of the agent's own. */
  asked: Asked | null;
  /** It wasn't sure that they heard it. */
  unheard: boolean;
  /** Asked twice in a row. */
  twice: boolean;
}

/** What the call last asked. */
function lastAsked(history: CallLine[]): LastQuestion {
  const lines = history.filter((l) => l.who === 'agent').map((l) => l.text.trim().toLowerCase()).reverse();
  const ending = (line: string) => (Object.keys(QUESTIONS) as Asked[]).find((q) => QUESTIONS[q].words.some((w) => line.endsWith(w.toLowerCase())));
  let unheard = false;
  for (const [i, line] of lines.entries()) {
    const asked = ending(line);
    if (asked === 'hello') unheard = true;
    else if (asked !== 'repeat' && asked !== 'wait') {
      return { asked: asked ?? (MORE.test(line) || !line.includes('?') ? 'more' : null), unheard, twice: asked !== undefined && i + 1 < lines.length && ending(lines[i + 1]) === asked };
    }
  }
  return { asked: null, unheard, twice: false };
}

// ───────────────────────── the words

/** Lines of "word: other ways to write it"; "-" for words that change nothing. */
function lexicon(lines: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of lines.trim().split('\n')) {
    const [word, others = ''] = line.trim().split(/: */);
    for (const form of [word, ...others.split(' ')]) if (form && form !== '-') map.set(form, word === '-' ? '' : word);
  }
  return map;
}

// English, and what both languages use.
const COMMON = lexicon(`
  -: please pls plz then just actually well um uh umm uhh hmm sorry پلیز سوری
  yes: yeah yep yup yess یس
  sure: definitely absolutely شیور
  course:
  inshallah: inshaallah inshaallaah انشاءاللہ انشااللہ
  no: nope نو
  ok: okay okey oke اوکے اوکی
  not:
  dont:
  never:
  now: ناؤ
  yet:
  today: todays ٹوڈے
  tomorrow: tomorrows ٹومارو
  good: گڈ
  great:
  fine: فائن
  perfect: پرفیکٹ
  cool:
  nice:
  alright:
  right:
  away:
  ready: ریڈی
  start: starting سٹارٹ اسٹارٹ
  begin: beginning
  session: sessions سیشن
  skip: سکپ اسکپ
  cancel: کینسل
  snooze:
  leave:
  forget:
  minute: minutes min mins mint mints minut minat منٹ منٹس
  moment:
  second: sec seconds سیکنڈ
  hour: hours
  half: ہاف
  quarter:
  more:
  later: لیٹر
  late: لیٹ
  back:
  delay: postpone
  busy: بزی
  maybe:
  little:
  bit:
  another:
  after:
  from:
  for:
  by:
  in:
  a:
  an:
  of:
  the:
  this:
  that:
  it:
  is: اس
  am:
  are:
  i:
  we:
  you: یو
  me:
  my:
  i am: im
  i have: ive
  i will: ill
  it is: its
  that is: thats
  what is: whats
  can not: cant cannot
  can:
  could:
  shall:
  would:
  will:
  want:
  need: needed
  wait:
  hold:
  make:
  give:
  move:
  push:
  lets:
  go:
  going:
  coming:
  come:
  leaving:
  way:
  be:
  ahead:
  do:
  to:
  so:
  and:
  as:
  already:
  did:
  doing:
  done: ڈن
  finished:
  completed:
  complete:
  have:
  had:
  take:
  taking:
  took:
  taken:
  ate:
  drank:
  called:
  sent:
  paid:
  time: ٹائم
  mood: موڈ
  nothing:
  else:
  all:
  everything:
  change: changes
  looks:
  sounds:
  arrived: reached
  here:
  thanks: تھینکس
  thank: تھینک
  very:
  much:
  lot:
  bye: بائے بائی
  goodbye:
  hello: hullo ہیلو
  hi: ہائے
  hey:
  hear:
  test: testing ٹیسٹ ٹیسٹنگ
  what:
  about:
  on:
  plan: plans پلان
  schedule: شیڈول شیڈیول شڈول سکیڈول سکیجول اسکیجول
  agenda:
  tell:
  read:
  out:
  show:
  got:
  there:
  call: phone ring کال فون
  remind: ریمائنڈ
  again:
  medicine: medicines medication pill pills tablet tablets میڈیسن
  1: one
  2: two
  3: three
  4: four
  5: five
  6: six
  7: seven
  8: eight
  9: nine
  10: ten
  11: eleven
  12: twelve
  15: fifteen
  20: twenty
  25:
  30: thirty
  35:
  40: forty fourty
  45:
  50: fifty
  60: sixty
`);

// Only Urdu: whoever says one of these is answered in Urdu.
const URDU = lexicon(`
  -: zara zra yaar yar bhai ذرا زرا یار بھائی تو نا
  haan: han haa ha ہاں ہا
  haan ji: haanji hanji
  ji: jee جی
  nahi: nahin nahe naheen nahein nai nhi نہیں نہی
  mat: مت
  theek: thik theak teek thek ٹھیک
  theek hai: theekhai thikhai
  acha: achha accha achcha اچھا
  sahi: sai صحیح سہی
  khoob: خوب
  bohat: bahut bohot buhat bht بہت
  sab: سب
  chalo: chalein chalen chalain chaliye چلو چلیں چلیے چلئے
  bas: bus بس
  zaroor: zarur ضرور
  zaroorat: zarurat ضرورت
  koi: کوئی
  kafi: kaafi کافی
  masroof: masruf مصروف
  waqt: وقت
  paas: پاس
  bilkul: بالکل بلکل
  tayyar: tayar tayyaar tyar taiyar taiyaar تیار
  abhi: abi ابھی
  ab: اب
  aaj: aj آج اج
  kal: کل
  shuru: shoro shuroo shru شروع
  kar: kr کر
  karo: kro کرو
  karein: karen karain krein kijiye kijiyega کریں کیجیے کیجئے کیجیئے
  kar do: kardo krdo کردو
  kar dein: kardein karden kardain کردیں کردیجیے
  karte: krte کرتے
  karta: krta کرتا
  karti: krti کرتی
  karna: krna karni karne کرنا کرنی کرنے
  karoon: karun کروں
  karein ge: karenge karengay karainge krenge کرینگے
  karoon ga: karunga karoonga krunga کرونگا
  karoon gi: karungi karoongi کرونگی
  ga: گا
  gi: گی
  ge: گے
  do: دو
  dein: den dain dijiye دیں دیجیے دیجئے
  dena: دینا
  hai: hay hy hae ہے
  hain: hein hen ہیں
  hoon: hun hu ہوں
  ho: ہو
  ho ga: hoga ہوگا
  ho gaya: hogaya hogya ہوگیا
  gaya: gya گیا
  gayi: gai گئی
  gaye: گئے
  chuka: چکا
  chuki: چکی
  chuke: چکے
  raha: رہا
  rahi: رہی
  rahe: رہے
  mein: main mai میں مین
  mein ne: maine meine
  ne: نے
  hum: ham ہم
  mera: میرا
  meri: میری
  mere: میرے
  apni: اپنی
  mujhe: mujhay mujhy mjhe mujhko مجھے
  yeh: ye یہ
  isay: ise isey isko اسے
  ko: کو
  ka: کا
  ki: کی
  ke: kay کے
  liye: liay liey لیے لئے لیئے
  liya: lia لیا
  li: لی
  diya: dia دیا
  di: دی
  leta: لیتا
  leti: لیتی
  lete: لیتے
  loon: lun لوں
  dete: deta deti دیتے دیتا دیتی
  lo: لو
  lein: len lijiye لیں لیجیے
  rehne: rehnay rahne rahnay رہنے
  chhor: chhod chor chod choro chhoro چھوڑ چھوڑو چھوڑیں
  sakta: سکتا
  sakti: سکتی
  sakte: سکتے
  sakoon: sakun سکوں
  sake: سکے
  ja: جا
  jana: جانا
  jaoon: jaun جاؤں
  jaoon ga: jaunga jaoonga jaonga جاؤنگا
  jaoon gi: jaungi jaoongi jaongi جاؤنگی
  jao: jaen jaein jayen jayein جاؤ جاو جائیں
  jata: جاتا
  jati: جاتی
  nikal: نکل
  pohanch: pahunch pohnch pahonch پہنچ
  baad: baadh بعد باد
  baat: بات
  aage: agay aagay آگے اگے
  aur: اور
  mazeed: mazid مزید
  ruko: ruk ruken rukein رکو رکیں رک
  thori: thodi تھوڑی
  der: دیر
  phir: fir پھر
  dobara: dubara dobarah دوبارہ دوبارا
  se: سے
  hi: ہی
  pehle: pehlay pahle پہلے
  khatam: khatm ختم
  mukammal: مکمل
  kha: کھا
  pi: pee پی
  le: لے
  de: دے
  bhej: بھیج
  khata: کھاتا
  khati: کھاتی
  khaoon: khaun کھاؤں
  peeta: پیتا
  peeti: پیتی
  parh: پڑھ
  likh: لکھ
  dawa: dawai dawaai dawayi دوا دوائی
  dawaiyan: دوائیں دوائیاں
  yaad: yad یاد
  dilana: دلانا
  dila: دلا
  dilao: dilaen dilaein دلاؤ دلاو دلائیں
  kuch: kuchh kuchch kch کچھ
  yehi: yahi یہی
  itna: اتنا
  badalna: badalni badalne بدلنا بدلنی بدلنے
  shukriya: shukria shukriyah شکریہ شکریا
  meherbani: mehrbani مہربانی
  allah: اللہ الله
  khuda: خدا
  hafiz: hafez hafis حافظ
  salam: salaam سلام
  assalam: asalam السلام
  alaikum: علیکم
  walaikum: walekum وعلیکم
  assalam o alaikum: assalamualaikum asalamualaikum assalamoalaikum
  o:
  awaaz: awaz آواز
  aa: آ
  kya: kia کیا
  bata: بتا
  batana: بتانا
  batao: btao batain bataen bataein batayen batayein bataiye بتاؤ بتاو بتائیں بتائیے بتایئے
  suna: سنا
  sunao: sunaen sunaein sunayen sunayein sunaiye سناؤ سناو سنائیں سنائیے
  kaam: kam کام
  din: دن
  poora: pura پورا
  ghante: ghanta ghantay ghanton گھنٹہ گھنٹے گھنٹا گھنٹوں
  aadhe: aadha aadhay adha adhe آدھا آدھے ادھا ادھے
  dedh: derh daidh ڈیڑھ
  1: ek aik
  5: paanch panch
  10: das dus
  15: pandrah pandra pandhra
  20: bees
  25: pachees pachis
  30: tees
  40: chalees chalis
  45: paintalees pantalees pentalees
  50: pachaas pachas
`);
// "دو" is also "do" and "نو" also "no": those two are only numbers before "minute"
for (let n = 1; n <= 60; n++) if (n !== 2 && n !== 9) URDU.set(urduNumber(n), String(n));

// A title may hold them, but they turn a sentence around.
const TURNS = new Set(['dont', 'not', 'never', 'mat', 'na', 'nahi', 'no', 'kab', 'kahan', 'kyun', 'why', 'when', 'where']);

interface Words {
  text: string;
  /** They speak Urdu. */
  urdu: boolean;
}

/** Longer than this is no usual answer; and over noise Whisper can write the same word dozens of times. */
const MOST_WORDS = 14;

/** What they said in one spelling, or null when a word is not known. `about`: what the call is about; its words may be in it, as "thing". */
function read(said: string, about: string): Words | null {
  let urdu = URDU_SCRIPT.test(said);
  const title = new Set(plain(about).split(' ').filter((w) => w.length > 1 && !TURNS.has(w)));
  const out: string[] = [];
  // "ان شاء اللہ" is three words, or one
  const list = plain(said).replace(/(^| )(?:ان ?شا ?ء? ?اللہ|in ?sha ?allah)(?= |$)/g, '$1inshallah').split(' ');
  if (list.length > MOST_WORDS) return null;
  for (const w of list) {
    // ۱۰ is 10
    const number = w.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    const common = /^\d+$/.test(number) ? String(Number(number)) : COMMON.get(w);
    const word = common ?? URDU.get(w) ?? (title.has(w) ? 'thing' : null);
    if (word === null) return null;
    if (common === undefined && URDU.has(w)) urdu = true;
    if (word) out.push(word);
  }
  // over a phone line "baad" (after) often comes in as "baat" (a talk): "das minute baat karunga"
  const text = out.join(' ').replace(/\b(minute|ghante) baat(?= (?:phir|dobara|call|yaad|karoon|karein|karte|karta|karti|kar)(?: |$)|$)/, '$1 baad');
  return text ? { text, urdu } : null;
}

/** "10m" for ten minutes, "an hour" and "aadhe ghante" included. */
const withMinutes = (text: string): string =>
  text
    .replace(/\b([2-5]0) ([1-9])\b/g, (_, tens, ones) => String(Number(tens) + Number(ones)))
    .replace(/\bdo (?=minute|ghante)/g, '2 ')
    .replace(/\bno (?=minute|ghante)/g, '9 ')
    .replace(/\b(?:(?:an?|1) )?(?:half|aadhe)(?: an?)? (?:hour|ghante)\b/g, '30 minute')
    .replace(/\b(?:a )?quarter of an hour\b/g, '15 minute')
    .replace(/\bdedh (?:hour|ghante)\b/g, '90 minute')
    .replace(/\ban? (hour|minute)\b/g, '1 $1')
    .replace(/\b(\d+) (?:hour|ghante)\b/g, (_, n) => `${Number(n) * 60} minute`)
    .replace(/\b(\d+) more minute\b/g, '$1 minute more')
    .replace(/\b(\d+) minute\b/g, '$1m');

// ───────────────────────── short answers: "haan", "theek hai", "nahi bas", "shukriya"

type Kind = 'bye' | 'no' | 'not yet' | 'busy' | 'never' | 'enough' | 'leave' | 'ok' | 'yes' | 'going' | 'again' | 'later' | 'wait' | 'thanks' | 'hello';
const DOING = 'kar|karo|karein|karte|karta|karti|karna|karoon|do|dein|lo|lein|hai|hain|hoon|ga|gi|ge|raha|rahi';
const DO = `(?:${DOING})`;
/** "… kar lete hain", "… kar sakte hain", "… kar dena" as well. */
const LET = `(?:${DOING}|lete|leta|leti|loon|dete|dena|sakte|sakta|sakti)`;

// tried in this order, so "good bye" is no "good" and "bilkul theek" no "bilkul"
const PHRASES: [Kind, RegExp][] = [
  ['bye', /^(?:bye(?: bye)?|good ?bye|(?:allah|khuda) hafiz)(?= |$)/],
  ['enough', /^(?:nothing(?: else)?(?: to change)?|no more|no change|that is (?:all|it)|(?:(?:bas|yehi|itna|hi) )*kafi(?: hai)?|(?:aur )?kuch (?:aur )?nahi(?: badalna)?(?: hai)?|bas(?: (?:yehi|itna)(?: hi)?)?|yehi|leave it as it is)(?= |$)/],
  ['leave', new RegExp(`^(?:(?:leave|forget) it|(?:(?:isay|is|ko|ab|yeh) )*(?:rehne|chhor)(?: ${LET})+)(?= |$)`)],
  ['never', /^(?:(?:do not|dont|never) (?:call|remind) me(?: again)?|(?:(?:ab|phir|dobara|mujhe|se) )*(?:call|yaad) (?:mat|nahi) (?:karna|karo|karein|dilana|dilao))(?= |$)/],
  ['not yet', /^(?:(?:i am )?not ready(?: yet)?|not (?:now|yet)|(?:mein )?abhi (?:mein )?(?:tayyar )?nahi(?: tayyar)?(?: hoon)?|(?:mein )?tayyar nahi(?: hoon)?)(?= |$)/],
  ['busy', /^(?:(?:i am )?busy(?: (?:right )?now)?|(?:i (?:have no|dont have|do not have)|no) time(?: (?:right )?now)?|(?:(?:mein|hum|abhi|bohat) )*(?:busy|masroof) (?:hoon|hain)|(?:(?:abhi|mera|mere|paas|mein) )*(?:mood|time|waqt) nahi(?: (?:hai|abhi|mera|mere|paas))*)(?= |$)/],
  ['no', /^(?:(?:(?:ab|is|ki|koi) )*zaroorat nahi(?: hai)?|nahi|no(?: need)?|not need)(?= |$)/],
  ['wait', /^(?:(?:wait|hold on)(?: (?:for )?(?:a|1)(?: (?:minute|moment|second|bit))?)?|(?:give me )?(?:a|1) (?:minute|moment|second)|[12] minute(?: (?:ruko(?: jao)?|do|dein))?|ruko(?: jao)?(?: [12] minute)?)(?= |$)/],
  ['going', /^(?:(?:i am|we are) (?:going|coming|leaving|(?:already )?(?:there|here)|on (?:my|the|our) way)|i (?:have )?arrived|(?:i|we) will (?:go|come|be there)|(?:mein |hum )?(?:(?:ja|aa|nikal) (?:raha|rahi|rahe)|pohanch (?:gaya|gayi|gaye)|jata|jati) (?:hoon|hain))(?: now)?(?= |$)/],
  ['ok', /^(?:got it|cool|nice|(?:(?:that|it|this|everything) is |i am |(?:(?:that|it) )?(?:looks|sounds) )?(?:ok|all good|good|great|fine|perfect|alright|all right)|(?:sab |bilkul |bohat )?(?:theek|sahi|acha|khoob)(?: hai)?|chalo|inshallah)(?= |$)/],
  ['yes', /^(?:yes|haan|ji|sure|of course|zaroor|bilkul|go ahead|(?:lets )?do it|kar (?:do|dein|lo|lein)|(?:i am |mein )?(?:ready|tayyar)(?: (?:hoon|now))?)(?= |$)/],
  ['again', new RegExp(`^(?:(?:(?:can|could|will|would) you )?(?:call|remind) me(?: back)?(?: again)?(?: later)?|(?:mujhe )?(?:(?:baad mein|phir|dobara)(?: se)? )*(?:yaad|call)(?: (?:dilana|dila|dilao|dena|${DO}))+)(?= |$)`)],
  ['later', new RegExp(
    '^(?:(?:(?:maybe|a|little|bit) )*(?:(?:(?:can|could) (?:i|we|you)|shall we|(?:i|we) (?:will|can|want to)|lets) )?(?:(?:do|start)(?: it)? )?(?:(?:maybe|a|little|bit) )*later|' +
      `(?:(?:kya|mein|hum|isay|yeh|ab|abhi) )*(?:thori der (?:baad|mein|se)|baad mein)(?: (?:shuru|start|kha|khaoon|${LET}))*)(?= |$)`,
  )],
  ['ok', /^(?:i|we) will (?:(?:do|start) it|start|be ready)(?: on time)?(?= |$)/],
  ['thanks', /^(?:(?:bohat )?(?:shukriya|meherbani)|thanks(?: a lot)?|thank you(?: (?:very|so) much)?)(?= |$)/],
  ['hello', /^(?:hello|hi|hey|(?:can|do) you hear me|(?:meri )?awaaz aa rahi hai|(?:(?:walaikum|assalam|salam|alaikum|o) ?)+|test|1 2 3(?: 4(?: 5)?)?)(?= |$)/],
];
const JOINS = /^(?:so|and|aur|phir|to|now)(?= )/;
const AFTER = /(?: (?:ok|theek hai|thanks|thank you|shukriya|bye|good ?bye|(?:allah|khuda) hafiz|ji|haan|yes))+$/;

/** A sentence without the "theek hai," before it and the ", shukriya" after it, one step at a time. */
interface Taken {
  text: string;
  before: Set<Kind>;
}

/** Each way to read it as a request; `short`: what it says when it is short answers and nothing more. After "later" or "call me again" comes no request. */
function takeApart(text: string): { requests: Taken[]; short: Set<Kind> | null } {
  const requests: Taken[] = [];
  let before = new Set<Kind>();
  let rest = text;
  while (rest) {
    if (!['later', 'again', 'never'].some((k) => before.has(k as Kind))) {
      requests.push({ text: rest, before });
      if (AFTER.test(rest)) requests.push({ text: rest.replace(AFTER, ''), before });
    }
    const phrase = PHRASES.map(([kind, form]) => ({ kind, found: form.exec(rest)?.[0] })).find((p) => p.found);
    const found = phrase?.found ?? JOINS.exec(rest)?.[0];
    // "baad mein nahi" is "not later"
    if (!found || (phrase?.kind === 'no' && before.has('later'))) return { requests, short: null };
    if (phrase) before = new Set([...before, phrase.kind]);
    rest = rest.slice(found.length).trimStart();
  }
  return { requests, short: before };
}

// ───────────────────────── requests

// (a word may stand only once in a group that repeats: else every repeat doubles the search)
const IT = '(?:it|the|my|this|session|isay|is|ko|yeh|ab|abhi|now|right|away)';

/** "Can we …?", "I want to …", "I will …": the same said as a wish. */
const WISH = /^(?:(?:can|could|will|would) (?:i|we|you)|(?:i|we) (?:will|can|want to)|lets) /;
/** Also how the phone itself asks ("shall we start?"): only for what it never says. */
const SHALL_WE = /^shall we /;
/** "Kya hum … kar sakte hain?" */
const CAN_WE = /^kya (?:(?:hum|mein) )?(?=.* sakt[aei](?: |$))/;

const START = [
  new RegExp(`^(?:(?:lets|i|i will|i am|i want to|we|we can|you can|i can|can you|can we) )?(?:start|begin)(?: ${IT})*$`),
  /^lets go$/,
  /^(?:(?:lets|i will|i can|we can|can i|can we) )?do it (?:now|right now|right away)$/,
  new RegExp(`^(?:(?:${IT}|mein|hum) )*(?:shuru|start)(?: (?:${LET}|${IT}))*$`),
];
const LATER = [
  /^(?:(?:make it|give me|snooze(?: it)?|start(?: (?:it|this))?|do (?:it|this|that)|move it|push it(?: back)?|delay it|i need|need|wait|it is)(?: (?:for|in|by))? )?(?:after )?(\d+)m (?:later|from now)$/,
  /^(?:(?:give me|snooze(?: it)?|push it(?: back)?|delay it|i need|need|wait)(?: (?:for|by))? )?(\d+)m more$/,
  /^(?:do|start|begin)(?: (?:it|this|that))? after (\d+)m$/,
  /^(?:push|delay)(?: (?:it|this|that))?(?: back)?(?: by)? (\d+)m$/,
  /^snooze(?: it)?(?: (?:for|by))?(?: (\d+)m)?$/,
  new RegExp(`^(?!.* (?:shuru|start) hai$)(?:(?:${IT}|phir|aur|mazeed|mein|hum) )*(\\d+)m (?:ke )?(?:baad|aur|mazeed)(?: (?:shuru|start|${LET}|${IT}))*$`),
  /^(\d+)m (?:ke )?baad ho sakt[aei](?: (?:hai|hain))?$/,
  /^(?:(?:isay|is|ko|yeh|thing|session) )*(\d+)m (?:aage|late) kar (?:do|dein|dena)$/,
  /^(?:(?:after|another|wait(?: for)?|give me|can i have|i need|need) )?(\d+)m(?: more)?$/,
  /^(?:(?:mujhe|abhi|aur|mazeed) )*(\d+)m(?: (?:aur|mazeed))? (?:ruko(?: jao)?|(?:de )?(?:do|dein))$/,
];
// from now on: the same as "later" once it is due
const FROM_NOW = [/^(?:(?:do|start|begin)(?: (?:it|this|that))? |be ready )?in (\d+)m$/, new RegExp(`^(?:(?:mein|hum|abhi) )*(\\d+)m mein(?: (?:shuru|start|${LET}))*$`)];
/** Around "10m" in "remind me about the medicine again in 10 minutes", "das minute baad phir call karna". */
const REMIND = new Set(
  ('can could will would you call remind me mujhe again dobara phir se yaad dilana dila dilao dena karna kar karo karein do dein about for the my it this that thing ' +
    'later more from now in after baad mein ke ka ki ko aur bata batao medicine dawa dawaiyan yes hai ' +
    'back take batana hum karoon karein karte karta karti kha khaoon le loon leta leti lete ga gi ge sakte sakta sakti hain hoon').split(' '),
);
const NOT_TODAY = [
  /^(?:not (?:today|this time)|leave it(?: for)? today|(?:i|we) can not(?: (?:do|start|make|go|come))?(?: it)? today)$/,
  /^(?:(?:i|we) (?:dont|do not) want to(?: (?:do|start)(?: it)?)?|(?:i (?:have no|dont have|do not have)|no) time) today$/,
  /^(?=(?:.* )?aaj(?: |$))(?:(?:aaj|mera|mere|paas) )*(?:mood|time|waqt) nahi(?: (?:hai|aaj|mera|mere|paas))*$/,
  /^(?:skip|cancel)(?: (?:it|this|that|the|session|thing|today|for|now))*$/,
  new RegExp(`^aaj (?:(?:ke liye|mein|hum|thing|${IT}) )*(?:nahi(?: (?:ho|ja|jana|jaoon|sakoon|sake|${LET}))*|(?:rehne|chhor|skip|cancel)(?: ${LET})*)$`),
  new RegExp(`^(?:(?:thing|${IT}) )*(?:skip|cancel)(?: ${LET})*(?: aaj)?$`),
];
/** About a class or an appointment. */
const CANT_GO = [/^(?:i|we) can not (?:go|come|make it)$/, /^(?:i am|we are) not (?:going|coming) today$/, /^(?:mein )?nahi (?:(?:ja|aa) (?:sakta|sakti|sakoon ga|sakoon gi)(?: hoon)?|jaoon (?:ga|gi))$/];
const DID_IT = [
  /^(?:(?:i|we|have|it|is) )*already (?:did|done|finished|completed)(?: (?:it|this|that|the|my|session|thing))*$/,
  /^i (?:have )?(?:already )?(?:did|done|finished|completed) (?:it|this|that|(?:the|my) (?:session|thing))(?: already)?$/,
  /^(?:(?:mein ne|hum ne|mein|hum|yeh|isay|session|thing|pehle|hi|se|ko|abhi) )*(?:khatam |mukammal )?(?:ho|kar) (?:gaya|gayi|chuka|chuki|chuke|liya|li|diya)(?: (?:hai|hoon|hain))?$/,
];
/** About a reminder, where "done" can mean nothing else: "I took it", "main ne dawa kha li". */
const DID_THAT = [
  /^(?:(?:i|we|am|have|it|is|already|all) )*(?:done|did|took|taken|had|finished|completed|ate|drank|called|sent|paid)(?: (?:it|this|that|the|my|to|thing|take|medicine|already|now))*$/,
  /^(?:(?:mein ne|hum ne|mein|yeh|isay|apni|mere|meri|pehle|hi|se|ko|ki|ka|abhi|thing|call|dawa|dawaiyan|medicine) )*(?:khatam |mukammal )?(?:ho|kar|kha|pi|le|de|bhej|parh|likh) (?:gaya|gayi|gaye|chuka|chuki|chuke|liya|li|liye|diya|di|leta|leti)(?: (?:hai|hoon|hain))?$/,
  // "I'm taking it now"
  /^i (?:will (?:do|take)|am (?:doing|taking)) (?:it|this|that|(?:(?:the|my) )?(?:thing|medicine))(?: right)? now$/,
  /^(?:(?:mein|thing|dawa|medicine) )*abhi (?:(?:thing|dawa|medicine) )*(?:khata|khati|peeta|peeti|leta|leti|karta|karti) hoon$/,
];

const PLAN_WORDS = new Set(
  ('what is are on my me the plan schedule agenda for today tomorrow tell read out show do i have to got there and about can could you all again now ' +
    'mera meri mere mujhe aaj kal ka ki ke kaam kya hai hain bata batao suna sunao dein aur phir dobara se din poora sab mein karna liye ab yeh').split(' '),
);
const PLAN = / (?:plan|schedule|agenda) | (?:aaj|kal) k[ae] (?:poora )?kaam /;
const TELL = / (?:what|tell|read|show|kya|bata|batao|suna|sunao) /;
const WHAT_IS_ON = [
  // "tomorrow's schedule?", "kal ka plan?"
  /^(?:(?:and|aur|my|the|mera|meri|mere|mujhe) )*(?:today|tomorrow|aaj|kal)(?: (?:ka|ke|ki|mera|meri|mere|poora))* (?:plan|schedule|agenda|kaam)$/,
  /^(?:(?:and|my|the) )*(?:plan|schedule|agenda)(?: (?:for|on|of))? (?:today|tomorrow)$/,
  /^what (?:do i have|have i got|is there|is on)(?: to do)?(?: (?:on|for))? (?:today|tomorrow)$/,
  /^(?:(?:mera|mujhe|mere) )*(?:aaj|kal)(?: (?:mera|mujhe|mere|ke|ka|din|mein))* kya(?: (?:kaam|karna|hai|hain))*$/,
  /^(?:mujhe )?(?:aaj|kal) ka (?:bata|batao|suna|sunao)(?: (?:do|dein))?$/,
];
/** Said right after a plan was read out. */
const AND_TOMORROW = /^(?:(?:what )?about |for )?tomorrow$|^kal(?: ka)?(?: (?:plan|schedule))?$/;

/** The day they want to hear, or null. */
function planOf(text: string, ofTheDay: boolean, today: string): string | null {
  const words = ` ${text} `;
  if (!text.split(' ').every((w) => PLAN_WORDS.has(w))) return null;
  if (!(PLAN.test(words) && TELL.test(words)) && !WHAT_IS_ON.some((f) => f.test(text)) && !(ofTheDay && AND_TOMORROW.test(text))) return null;
  const tomorrow = / (?:tomorrow|kal) /.test(words);
  if (tomorrow && / (?:today|aaj) /.test(words)) return null; // both: too much for one answer
  return tomorrow ? addDays(today, 1) : today;
}

const minutesIn = (forms: RegExp[], text: string): number | null => {
  for (const form of forms) {
    const m = form.exec(text);
    if (m) return Number(m[1] ?? 10);
  }
  return null;
};

// ───────────────────────── the answer

const LIVE = new Set<Block['status']>(['planned', 'snoozed', 'missed']);
/** Closer than this, "yes, I am ready" means now. */
const ABOUT_TO_BEGIN = 5;
/** Less than this before its time, a second call at its time makes no sense. */
const TOO_SOON = 3;

const SAY = {
  start: ["Great, let's start.", 'Bohat khoob, shuru karte hain.', 'بہت خوب، شروع کرتے ہیں۔'],
  skip: ["Okay, we'll leave it for today. Bye.", 'Theek hai, aaj ke liye chhor dete hain. Allah Hafiz.', 'ٹھیک ہے، آج کے لیے چھوڑ دیتے ہیں۔ اللہ حافظ۔'],
  done: ['Well done. Bye.', 'Bohat khoob. Allah Hafiz.', 'بہت خوب۔ اللہ حافظ۔'],
  bye: ['Okay. Bye.', 'Theek hai. Allah Hafiz.', 'ٹھیک ہے۔ اللہ حافظ۔'],
  plan: ['Sure, here it is.', 'Ji, suniye.', 'جی، سنیے۔'],
  hear: ['I can hear you well. You can ask me, for example:', 'Aap ki awaaz theek aa rahi hai. Aap pooch sakte hain, jaise:', 'آپ کی آواز ٹھیک آ رہی ہے۔ آپ پوچھ سکتے ہیں، جیسے:'],
  works: ['Great, the call works. Bye.', 'Bohat khoob, call theek kaam kar rahi hai. Allah Hafiz.', 'بہت خوب، کال ٹھیک کام کر رہی ہے۔ اللہ حافظ۔'],
  change: ['What shall I change?', 'Ji boliye, kya badalna hai?', 'جی بولیے، کیا بدلنا ہے؟'],
  add: ['What shall I add, and when?', 'Kya rakhna hai, aur kab?', 'کیا رکھنا ہے، اور کب؟'],
  goAhead: ['Go ahead.', 'Ji, boliye.', 'جی، بولیے۔'],
  good: ['Great. Bye.', 'Bohat khoob. Allah Hafiz.', 'بہت خوب۔ اللہ حافظ۔'],
} satisfies Record<string, Question>;

const later = (minutes: number): Question => {
  const [en, roman, urdu] = sayLength(minutes);
  return [`Okay, the session is now ${en} later.`, `Theek hai, session ${roman} baad kar diya.`, `ٹھیک ہے، سیشن ${urdu} بعد کر دیا۔`];
};
const callIn = (minutes: number): Question => {
  const [en, roman, urdu] = sayLength(minutes);
  return [`Okay, I will call you again in ${en}. Bye.`, `Theek hai, ${roman} baad phir call aayegi. Allah Hafiz.`, `ٹھیک ہے، ${urdu} بعد پھر کال آئے گی۔ اللہ حافظ۔`];
};
const callAt = (time: string): Question => {
  const [en, roman, urdu] = sayTime(time);
  return [`Okay, I will call you again at ${en}. Bye.`, `Theek hai, ${roman} phir call aayegi. Allah Hafiz.`, `ٹھیک ہے، ${urdu} پھر کال آئے گی۔ اللہ حافظ۔`];
};
const OKAY: Question = ['Okay.', 'Theek hai.', 'ٹھیک ہے۔'];
const GREAT: Question = ['Great.', 'Bohat khoob.', 'بہت خوب۔'];
const NO_CALLS: Question = ['Okay, no more calls.', 'Theek hai, ab call nahi aayegi.', 'ٹھیک ہے، اب کال نہیں آئے گی۔'];
/** The notification at its own time always comes, whatever was said on the call. */
const noteAt = ([a, b, c]: Question, time: string): Question => {
  const [en, roman, urdu] = sayTime(time);
  return [
    `${a} You will get a notification at ${en}. Bye.`,
    `${b} ${capital(roman)} notification aa jayegi. Allah Hafiz.`,
    `${c} ${urdu} نوٹیفکیشن آ جائے گی۔ اللہ حافظ۔`,
  ];
};
const thenAsk = ([a, b, c]: Question, q: Asked): Question => {
  const [en, roman, urdu] = QUESTIONS[q].words;
  return [`${a} ${en}`, `${b} ${roman}`, `${c} ${urdu}`];
};

interface Answer {
  say: Question;
  /** Nothing to do when left out. */
  action?: Partial<CallAction> & Pick<CallAction, 'type'>;
  /** The call goes on: something was asked, or is read out next. */
  stay?: boolean;
}

interface Situation {
  state: AppState;
  now: Date;
  subject: CallSubject;
  history: CallLine[];
}

/** One request, or null when it is none of the usual ones. */
function request({ text, before }: Taken, { state, now, subject }: Situation, asked: Asked | null): Answer | null {
  const { about, block } = subject;
  const today = localDate(now, state.profile.timezone);
  const date = planOf(text, about === 'day' || about === 'test', today);
  if (date) return { say: SAY.plan, action: { type: 'plan', date }, stay: true };

  const note = about === 'note';
  const live = block && LIVE.has(block.status) ? block : null;
  if (!note && !live) return null;
  const session = live?.kind === 'session';
  const timed = withMinutes(text).replace(CAN_WE, '');
  const wish = timed.replace(WISH, '');
  const is = (forms: RegExp[]) => forms.some((f) => f.test(timed));

  if (is(NOT_TODAY) || NOT_TODAY.some((f) => f.test(wish))) return { say: SAY.skip, action: { type: 'skip' } };
  if (note) {
    if (is(DID_THAT)) return { say: SAY.done, action: { type: 'done' } };
    const words = timed.split(' ');
    const times = words.filter((w) => /^\d+m$/.test(w));
    const minutes = asked === 'minutes' && /^(?:in |after )?\d+$/.test(timed) ? Number(/\d+/.exec(timed)![0]) : times.length === 1 ? parseInt(times[0]) : 0;
    const only = words.length === 1; // "ek minute" is "wait a moment"
    if (minutes >= (only ? 5 : 2) && minutes <= 720 && words.every((w) => /^\d+m?$/.test(w) || REMIND.has(w))) {
      return { say: callIn(minutes), action: { type: 'snooze', minutes } };
    }
    return null;
  }
  if (!session) return is(CANT_GO) ? { say: SAY.skip, action: { type: 'skip' } } : null;
  if (is(DID_IT)) return { say: SAY.done, action: { type: 'done' } };
  if (is(START) && ![...REFUSED, 'busy' as const].some((k) => before.has(k))) return { say: SAY.start, action: { type: 'start' } };
  const due = minutesBetween(now, live!.starts_at) < 1;
  const forms = due ? [...LATER, ...FROM_NOW] : LATER;
  const minutes = asked === 'later' && /^(?:after )?\d+$/.test(timed) ? Number(/\d+/.exec(timed)![0]) : minutesIn(forms, timed) ?? minutesIn(forms, wish.replace(SHALL_WE, ''));
  return minutes !== null && minutes >= 5 && minutes <= 120 ? { say: later(minutes), action: { type: 'snooze', minutes } } : null;
}

const REFUSED: Kind[] = ['no', 'not yet', 'enough', 'leave', 'never'];

/** "Haan", "theek hai", "nahi, bas, shukriya": what it means after what was asked. `asks`: said as a question ("ji?"). */
function shortAnswer(said: Set<Kind>, asks: boolean, { state, now, subject, history }: Situation): Answer | null {
  const { asked, unheard, twice } = lastAsked(history);
  const has = (...kinds: Kind[]) => kinds.some((k) => said.has(k));
  const only = (...kinds: Kind[]) => [...said].every((k) => kinds.includes(k));
  const goodbye: Answer = { say: SAY.bye };
  if (has('wait')) return only('wait', 'ok', 'yes', 'hello') ? { say: QUESTIONS.wait.words, stay: true } : null;
  if (!asked) return only('bye', 'thanks') && has('bye') ? goodbye : null;
  if (asked === 'test') {
    if (has(...REFUSED, 'bye') || (has('thanks') && has('yes', 'ok'))) return { say: SAY.works };
    return only('hello', 'yes', 'ok') ? { say: thenAsk(SAY.hear, 'test'), stay: true } : null;
  }
  const spoken = history.some((l) => l.who === 'user');
  if (only('hello') || (!spoken && has('hello') && only('hello', 'yes'))) return { say: thenAsk(['Hello.', 'Ji.', 'جی۔'], asked), stay: true };
  if (unheard && only('hello', 'yes', 'ok')) return { say: thenAsk(['Good.', 'Ji.', 'جی۔'], asked), stay: true };
  if (asks && !twice && only('yes', 'ok', 'hello')) return { say: QUESTIONS[asked].words, stay: true };
  // "thank you" as the very first words may have been noise
  const thanked = only('thanks', 'bye', 'hello') && (has('bye') || spoken);
  const time = (at: string) => localTime(at, state.profile.timezone);

  if (has('again', 'never') && asked !== 'again') return null;
  if (has('busy') && asked !== 'ready' && asked !== 'start' && asked !== 'again') return null;
  if (has('going') && !(asked === 'change' && !has(...REFUSED))) return null;

  switch (asked) {
    case 'ready':
    case 'start': {
      const { block } = subject;
      if (!block || block.kind !== 'session' || !LIVE.has(block.status)) return null;
      if (has('leave')) return { say: SAY.skip, action: { type: 'skip' } };
      if (has('no', 'not yet', 'later', 'busy')) return has('bye') ? goodbye : { say: thenAsk(OKAY, 'later'), stay: true };
      if (has('enough')) return null;
      if (!has('yes', 'ok')) return has('bye') ? goodbye : null;
      return asked === 'ready' && minutesBetween(now, block.starts_at) > ABOUT_TO_BEGIN
        ? { say: noteAt(GREAT, time(block.starts_at)) }
        : { say: SAY.start, action: { type: 'start' } };
    }
    case 'again': {
      if (subject.about !== 'note' || !subject.at) return null;
      const left = minutesBetween(now, subject.at);
      const again = has('yes', 'not yet', 'later', 'again', 'busy');
      if (has('no', 'enough', 'leave', 'never')) {
        if (again) return null;
        return left > 0 ? { say: noteAt(NO_CALLS, time(subject.at)) } : { say: SAY.bye, action: { type: 'skip' } };
      }
      if (again) {
        if (left < TOO_SOON) return { say: thenAsk(OKAY, 'minutes'), stay: true };
        // that call takes the place of what is still planned for this reminder
        const at = time(subject.at);
        return { say: callAt(at), action: { type: 'move', date: localDate(subject.at, state.profile.timezone), time: at } };
      }
      if (has('ok')) return left > 0 ? { say: noteAt(OKAY, time(subject.at)) } : goodbye;
      return thanked ? goodbye : null;
    }
    case 'later':
      return has('leave') ? { say: SAY.skip, action: { type: 'skip' } } : has('bye') ? goodbye : null;
    case 'add':
      if (has(...REFUSED)) return goodbye;
      return has('yes', 'ok') ? { say: SAY.add, stay: true } : thanked ? goodbye : null;
    case 'change':
    case 'changeDay':
    case 'more':
      if (has('later')) return null;
      if (has('going')) return { say: SAY.good };
      // "ji, theek hai" is "yes, fine", not "yes, change it"
      if (has(...REFUSED, 'ok')) return goodbye;
      if (has('yes')) return { say: asked === 'more' ? SAY.goAhead : SAY.change, stay: true };
      return thanked ? goodbye : null;
    default:
      return thanked && has('bye') ? goodbye : null;
  }
}

/** Urdu is written down in its own script; on the screen it stands in Roman letters. "میں" is "I" and "in". */
const inRoman = (text: string): string =>
  capital(text.replace(/(^|(?:haan|ji|nahi|aaj|kal|abhi|phir|aur|acha|hai|ok|yes) )mein\b/g, '$1main').replace(/\b(allah|khuda) hafiz\b/g, (_, who) => `${capital(who)} Hafiz`));

/**
 * A Roman Urdu line in which the model wrote a word or two in Urdu letters ("phone karne ke لیے"):
 * those in Roman ones as well. As it is when one of them is not known, or all of it is Urdu.
 */
export function strayUrdu(line: string): string {
  if (!URDU_SCRIPT.test(line) || !/[a-z]/i.test(line)) return line;
  const roman = line.replace(/[\u0620-\u06D3\u06D5-\u06FF]+/g, (word) => COMMON.get(word) || URDU.get(word) || word).replace(/،/g, ',').replace(/۔/g, '.');
  return URDU_SCRIPT.test(roman) ? line : roman;
}

/** "Not today?" is a question; "can I have ten more minutes?" is none, and "das minute baad kar lein?" neither. */
const isWish = (text: string, type: CallAction['type']): boolean =>
  /^(?:can|could|will|would) /.test(text) || (/ sakt[aei](?: |$)/.test(text) && !/ nahi(?: |$)/.test(text)) ||
  (type === 'snooze' && (SHALL_WE.test(text) || / kar (?:lein|lete hain)$/.test(text)));

/** The answer to one of the usual things, as the model would give it; null: ask the model. */
export function usualAnswer(said: string, situation: Situation): CallReply | null {
  const { state, subject, history } = situation;
  const words = read(said, subject.block?.title ?? subject.note ?? '');
  if (!words) return null;
  const { requests, short } = takeApart(words.text);
  const { asked } = lastAsked(history);
  const asks = /[?؟]\s*$/.test(said);
  let answer: Answer | null = null;
  for (const r of requests) answer ??= request(r, situation, asked);
  answer ??= short && shortAnswer(short, asks, situation);
  if (!answer) return null;
  if (asks && answer.action && answer.action.type !== 'plan' && !isWish(words.text, answer.action.type)) return null;
  const { text, voice } = inLanguage(answer.say, state.profile.language === 'ur-Latn' || words.urdu);
  return {
    heard: URDU_SCRIPT.test(said) ? inRoman(words.text) : said.trim(),
    asked_date: null,
    asked_time: null,
    reply: text,
    reply_voice: voice,
    action: { type: 'none', item: null, minutes: null, date: null, time: null, title: null, focus: null, request: null, ...answer.action },
    end_call: !answer.stay,
  };
}
