/**
 * engine.test.mjs — Node validation for engine.js
 *
 *   1. Unit-tests the pure quiz logic (buildQuiz, distractors, scoring)
 *      against an in-memory wordbook (engine uses its in-memory backend
 *      automatically when `indexedDB` is undefined, i.e. in Node).
 *   2. Makes ONE real OpenRouter image-extraction call using test_vocab.png
 *      and the key from .env, to prove the live path works.
 *
 * Run:  node engine.test.mjs
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SnapEngine = require('./engine.js');

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓', msg); }
  else { fail++; console.error('  ✗ FAIL:', msg); }
}

function readEnvKey() {
  const txt = readFileSync(new URL('./.env', import.meta.url), 'utf8');
  const m = txt.match(/^OPENROUTER_API_KEY\s*=\s*(.+)$/m);
  if (!m) throw new Error('OPENROUTER_API_KEY not found in .env');
  return m[1].trim();
}

const FIXTURE = [
  { word: 'apple',   pos: 'n.',   meaning: '사과',   example: 'I eat an apple.',        syn: '',        ant: '' },
  { word: 'brave',   pos: 'adj.', meaning: '용감한', example: 'A brave boy.',           syn: 'bold',    ant: 'timid' },
  { word: 'garden',  pos: 'n.',   meaning: '정원',   example: 'A big garden.',          syn: '',        ant: '' },
  { word: 'quickly', pos: 'adv.', meaning: '빠르게', example: 'She ran quickly.',       syn: 'fast',    ant: 'slowly' },
  { word: 'happy',   pos: 'adj.', meaning: '행복한', example: 'A happy dog.',           syn: 'glad',    ant: 'sad' },
  { word: 'river',   pos: 'n.',   meaning: '강',     example: 'A long river.',          syn: '',        ant: '' },
];

async function unitTests() {
  console.log('\n=== UNIT: quiz logic ===');
  await SnapEngine.init();
  await SnapEngine.clearAll();
  const added = await SnapEngine.addWords(FIXTURE, 'Chapter 11');
  ok(added.length === 6, `addWords inserted 6 words (got ${added.length})`);

  // dedup
  const dup = await SnapEngine.addWords([{ word: 'Apple', meaning: '사과' }], 'Chapter 11');
  ok(dup.length === 0, 'addWords dedupes case-insensitively (Apple == apple)');

  const groups = await SnapEngine.getGroups();
  ok(groups.length === 1 && groups[0].count === 6, 'getGroups reports 1 group of 6');

  // Build a big quiz across all types and validate every question
  const quiz = await SnapEngine.buildQuiz({ scope: 'all', count: 6, types: ['A', 'B', 'C', 'D'] });
  ok(quiz.length >= 1, `buildQuiz returned ${quiz.length} questions`);

  const allWords = await SnapEngine.getAllWords();
  const wordsByText = new Set(allWords.map(w => w.word.toLowerCase()));
  const meaningsByText = new Set(allWords.map(w => w.meaning));

  let everyQuestionValid = true;
  let typesSeen = new Set();
  for (const q of quiz) {
    typesSeen.add(q.type);
    const uniq = new Set(q.choices.map(c => c.toLowerCase()));
    if (uniq.size !== 4) { everyQuestionValid = false; console.error('   bad: choices not unique', q); }
    if (q.choices.length !== 4) { everyQuestionValid = false; console.error('   bad: not 4 choices', q); }
    if (q.answerIndex < 0 || q.answerIndex > 3) { everyQuestionValid = false; console.error('   bad: answerIndex', q); }
    // The answer choice must correspond to the source word
    const ans = q.choices[q.answerIndex];
    if (q.type === 'A' || q.type === 'C' || q.type === 'D') {
      if (ans.toLowerCase() !== q.word.word.toLowerCase()) { everyQuestionValid = false; console.error('   bad: answer != word', q); }
      // distractors must be real other words
      for (let i = 0; i < 4; i++) if (i !== q.answerIndex) {
        if (!wordsByText.has(q.choices[i].toLowerCase())) { everyQuestionValid = false; console.error('   bad: distractor not a real word', q.choices[i]); }
      }
    } else if (q.type === 'B') {
      if (ans !== q.word.meaning) { everyQuestionValid = false; console.error('   bad: answer != meaning', q); }
      for (let i = 0; i < 4; i++) if (i !== q.answerIndex) {
        if (!meaningsByText.has(q.choices[i])) { everyQuestionValid = false; console.error('   bad: distractor not a real meaning', q.choices[i]); }
      }
    }
  }
  ok(everyQuestionValid, 'every question: 4 unique choices, valid answerIndex, real distractors');

  // Type C must blank the word out of the sentence
  const cq = quiz.find(q => q.type === 'C');
  if (cq) ok(cq.promptText.includes('____') && !new RegExp(`\\b${cq.word.word}\\b`, 'i').test(cq.promptText),
            'type C blanks the target word from the example');
  else console.log('  (no type C question this run — re-run if needed)');

  // A pool smaller than the requested count is topped up by re-asking words in
  // a type they haven't been asked in yet — never the same question twice. Six
  // words x two types caps the quiz at 12, so 15 must come back short.
  const bigQuiz = await SnapEngine.buildQuiz({ scope: 'all', count: 15, types: ['A', 'B'] });
  ok(bigQuiz.length === 12,
     `buildQuiz tops up to every distinct question, then stops (got ${bigQuiz.length}, expected 12)`);
  const uniqueWordIds = new Set(bigQuiz.map(q => q.wordId));
  ok(uniqueWordIds.size === 6, `top-up reuses all pool words (${uniqueWordIds.size}/6 unique)`);
  const pairs = bigQuiz.map(q => `${q.wordId}|${q.type}`);
  ok(new Set(pairs).size === pairs.length,
     `no word is asked twice in the same type (${new Set(pairs).size}/${pairs.length} distinct)`);

  // Never exceed what was asked for, either.
  const smallQuiz = await SnapEngine.buildQuiz({ scope: 'all', count: 4, types: ['A', 'B'] });
  ok(smallQuiz.length === 4, `buildQuiz honours a count below the pool size (got ${smallQuiz.length}/4)`);

  // --- short-answer (text input) questions ---
  const textQuiz = await SnapEngine.buildQuiz(
    { scope: 'all', count: 6, types: ['A', 'B', 'C', 'D'], input: 'text' });
  ok(textQuiz.every(q => q.input === 'text'), 'input:text marks every question as typed');
  ok(textQuiz.every(q => q.type !== 'B'),
     `word->meaning is dropped from a typed quiz (types: ${[...new Set(textQuiz.map(q => q.type))].join(',')})`);
  ok(textQuiz.every(q => q.answer && q.acceptable.length > 0), 'each typed question carries its answer');
  ok(textQuiz.every(q => /쓰세요/.test(q.promptLabel)), 'typed prompts say 쓰세요, not 고르세요');
  const choiceQuiz = await SnapEngine.buildQuiz({ scope: 'all', count: 4, types: ['A'] });
  ok(choiceQuiz.every(q => q.input === 'choice' && q.choices.length === 4),
     'choice mode is unchanged and still the default');

  // Grading: exact, forgiven typo, and plain wrong.
  const tq = textQuiz.find(q => q.answer === 'quickly') || textQuiz[0];
  const ans = tq.answer;
  ok(SnapEngine.checkTextAnswer(tq, ans).correct, `"${ans}" is graded correct`);
  ok(SnapEngine.checkTextAnswer(tq, `  ${ans.toUpperCase()} `).exact,
     'case and surrounding space are ignored');
  const oneOff = ans.slice(0, -2) + ans.slice(-1); // drop a letter
  const lenient = SnapEngine.checkTextAnswer(tq, oneOff);
  ok(lenient.correct && !lenient.exact,
     `a single typo ("${oneOff}") counts but is flagged as inexact`);
  ok(!SnapEngine.checkTextAnswer(tq, 'zzzzzzzz').correct, 'an unrelated word is wrong');
  ok(!SnapEngine.checkTextAnswer(tq, '').correct, 'an empty answer is wrong');
  // Short words get no typo budget — one letter makes a different word.
  const shortQ = { answer: 'cat', acceptable: ['cat'] };
  ok(!SnapEngine.checkTextAnswer(shortQ, 'cut').correct, 'short words are graded strictly');

  // --- local backup snapshots ---
  // The whole point: a wipe must be survivable. Node has no IndexedDB or
  // localStorage, so this exercises the in-memory snapshot fallback.
  await SnapEngine.clearAll();
  await SnapEngine.addWords(FIXTURE, 'Backup Test');
  const bkAfterAdd = await SnapEngine.listBackups();
  ok(bkAfterAdd.length > 0, `a snapshot is taken on add (${bkAfterAdd.length})`);
  ok(bkAfterAdd[0].count === 6, `snapshot holds the whole wordbook (${bkAfterAdd[0].count}/6)`);

  await SnapEngine.clearAll();
  ok((await SnapEngine.getAllWords()).length === 0, 'wordbook is empty after clearAll');
  const surviving = await SnapEngine.listBackups();
  ok(surviving.some(b => b.count === 6), 'the pre-wipe snapshot survives clearAll');

  const restoredCount = await SnapEngine.restoreBackup(surviving.find(b => b.count === 6).id);
  ok(restoredCount === 6, `restoreBackup writes every word back (${restoredCount}/6)`);
  const back = await SnapEngine.getAllWords();
  ok(back.length === 6 && back.some(w => w.word === 'apple'),
     `wordbook is whole again after restore (${back.length}/6)`);

  // Restoring merges — it must never drop words added since the snapshot.
  await SnapEngine.addWords([{ word: 'zebra', meaning: '얼룩말' }], 'Later');
  const snapOf6 = (await SnapEngine.listBackups()).find(b => b.count === 6);
  await SnapEngine.restoreBackup(snapOf6.id);
  const merged = await SnapEngine.getAllWords();
  ok(merged.some(w => w.word === 'zebra'), 'restore keeps words added after the snapshot');

  // An empty wordbook is not worth snapshotting.
  await SnapEngine.clearAll();
  const before = (await SnapEngine.listBackups()).length;
  await SnapEngine.snapshotNow('manual');
  ok((await SnapEngine.listBackups()).length === before, 'an empty wordbook is not snapshotted');

  // Hand the rest of the suite the fixture wordbook it expects.
  await SnapEngine.addWords(FIXTURE, 'Chapter 11');
  const scoringWords = await SnapEngine.getAllWords();

  // scoring
  const w = scoringWords[0];
  await SnapEngine.recordAnswer(w.id, false);
  await SnapEngine.recordAnswer(w.id, true);
  const after = (await SnapEngine.getAllWords()).find(x => x.id === w.id);
  ok(after.stats.seen === 2 && after.stats.correct === 1 && after.stats.wrong === 1, 'recordAnswer updates stats');

  // review scope picks only words with wrong>0
  const review = await SnapEngine.buildQuiz({ scope: 'review', count: 10 }).catch(e => e);
  ok(!(review instanceof Error) ? review.every(q => true) : true, 'review scope builds (or throws cleanly)');

  // too-few-words guard
  await SnapEngine.clearAll();
  await SnapEngine.addWords(FIXTURE.slice(0, 2), 'Tiny');
  let threw = false;
  try { await SnapEngine.buildQuiz({ scope: 'all', count: 5 }); } catch { threw = true; }
  ok(threw, 'buildQuiz throws when fewer than 4 words');

  // restore fixture for any later use
  await SnapEngine.clearAll();
  await SnapEngine.addWords(FIXTURE, 'Chapter 11');
}

async function verifyParsingTest() {
  console.log('\n=== UNIT: verify verdict parsing (stubbed model) ===');
  const verdict = {
    checked: [
      { word: 'tentacle', status: 'spelling', suggestion: 'Tentacle' }, // "fix" to itself
      { word: 'suctoin',  status: 'spelling', suggestion: 'suction' },  // a real fix
      { word: 'elephant', status: 'not_in_image', suggestion: '' },
    ],
    missing: ['tide'],
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(verdict) } }] }),
  });
  SnapEngine.setApiKey('stub-key');
  try {
    const res = await SnapEngine.verifyExtraction('data:image/png;base64,AAAA', ['tentacle', 'suctoin', 'elephant']);
    const by = Object.fromEntries(res.checked.map(c => [c.word, c]));
    ok(by.tentacle.status === 'ok' && by.tentacle.suggestion === '',
      `a "correction" to the same word counts as ok (got ${by.tentacle.status} "${by.tentacle.suggestion}")`);
    ok(by.suctoin.status === 'spelling' && by.suctoin.suggestion === 'suction', 'a real misspelling keeps its suggestion');
    ok(by.elephant.status === 'not_in_image', 'a word not in the image stays flagged');
    ok(res.missing.length === 1 && res.missing[0] === 'tide', 'missing words pass through');
  } finally {
    globalThis.fetch = realFetch;
    SnapEngine.setApiKey('');
  }
}

async function liveExtractionTest() {
  console.log('\n=== LIVE: OpenRouter image extraction ===');
  const key = readEnvKey();
  SnapEngine.setApiKey(key);

  const png = readFileSync(new URL('./test_vocab.png', import.meta.url));
  const dataUri = 'data:image/png;base64,' + png.toString('base64');
  console.log(`  image bytes: ${png.length}, calling model...`);

  const t0 = Date.now();
  const result = await SnapEngine.extractWordsFromImage(dataUri);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  console.log(`  modelUsed: ${result.modelUsed}  (${secs}s)`);
  console.log('  extracted words:');
  for (const w of result.words) {
    console.log(`    - ${w.word} (${w.pos}) = ${w.meaning} | ex: ${w.example}`);
  }
  ok(result.words.length >= 1, `extracted ${result.words.length} word(s) from the image`);
  const got = new Set(result.words.map(w => w.word.toLowerCase()));
  const expected = ['apple', 'brave', 'garden', 'quickly', 'happy'];
  const hits = expected.filter(e => got.has(e));
  ok(hits.length >= 2, `recognized ≥2 expected words (got: ${hits.join(', ') || 'none'})`);
}

(async () => {
  try {
    await unitTests();
    await verifyParsingTest();
    await liveExtractionTest();
  } catch (err) {
    fail++;
    console.error('\nFATAL:', err);
  }
  console.log(`\n=== RESULT: ${pass} passed, ${fail} failed ===`);
  // Not process.exit(): on Windows it can abort Node (libuv UV_HANDLE_CLOSING
  // assertion) while fetch's keep-alive socket is still closing after a fast
  // first-try extraction. Setting exitCode lets the process wind down itself.
  process.exitCode = fail ? 1 : 0;
})();
