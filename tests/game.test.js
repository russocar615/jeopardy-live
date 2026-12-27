import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { io as createClient } from 'socket.io-client';

// Short timers make the real timers fast enough to test.
process.env.READING_FALLBACK_MS = '5000';
process.env.BUZZ_WINDOW_MS = '350';
process.env.ANSWER_WINDOW_MS = '450';
process.env.SELECTION_WINDOW_MS = '700';

const { createGameServer, normalizeAnswer, isCorrectAnswer } = await import('../server/index.js');
const { default: QUESTIONS } = await import('../server/questions.js');
const { CATEGORY_LIST, MAX_BOARD_CATEGORIES, QUESTIONS_PER_CATEGORY } = await import(
  '../shared/categoryList.js'
);

const { server, io: serverIo } = createGameServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const URL = `http://127.0.0.1:${port}`;

const sockets = new Set();
const latest = new Map();
const connect = () =>
  new Promise((resolve, reject) => {
    const socket = createClient(URL, { transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.add(socket);
    socket.on('state', (state) => latest.set(socket, state));
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });

const emit = (socket, event, payload = {}) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} timed out`)), 4000);
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });

function waitForState(socket, predicate, label = 'state', timeout = 4000) {
  if (latest.has(socket) && predicate(latest.get(socket))) return Promise.resolve(latest.get(socket));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('state', onState);
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeout);
    function onState(state) {
      if (!predicate(state)) return;
      clearTimeout(timer);
      socket.off('state', onState);
      resolve(state);
    }
    socket.on('state', onState);
  });
}

after(async () => {
  for (const socket of sockets) socket.disconnect();
  await new Promise((resolve) => serverIo.close(resolve));
});

test('question bank has 34 categories with 5 complete questions each', () => {
  assert.equal(CATEGORY_LIST.length, 34);
  assert.equal(MAX_BOARD_CATEGORIES, 6);
  assert.equal(QUESTIONS_PER_CATEGORY, 5);
  for (const category of CATEGORY_LIST) {
    assert.equal(QUESTIONS[category.id].length, 5, `${category.id} should have 5 questions`);
    for (const question of QUESTIONS[category.id]) {
      assert.ok(question.clue.length > 10);
      assert.ok(question.answer.length > 0);
      assert.ok(question.accept.length > 0);
      assert.equal(isCorrectAnswer(question.answer, question), true, `${category.id}: ${question.answer} should match itself`);
    }
  }
});

test('answer checking accepts natural phrasing and rejects wrong answers', () => {
  assert.equal(normalizeAnswer('What is the Eiffel Tower?'), 'eiffel tower');
  assert.equal(normalizeAnswer('Who was Pelé?'), 'pele');

  const casablanca = QUESTIONS['movie-classics'][0];
  assert.equal(isCorrectAnswer('What is Casablanca?', casablanca), true);
  assert.equal(isCorrectAnswer('casablanca!', casablanca), true);
  assert.equal(isCorrectAnswer('Citizen Kane', casablanca), false);

  const pyramid = QUESTIONS['ancient-history'][0];
  assert.equal(isCorrectAnswer('The Great Pyramid of Giza', pyramid), true);
  assert.equal(isCorrectAnswer('pyramid', pyramid), true);

  const salt = QUESTIONS.chemistry[2];
  assert.equal(isCorrectAnswer('sodium chloride', salt), true);
  assert.equal(isCorrectAnswer('NaCl', salt), true);
  assert.equal(isCorrectAnswer('sodium chlorate', salt), false);

  const kennedy = QUESTIONS['us-presidents'][2];
  assert.equal(isCorrectAnswer('J.F.K.', kennedy), true);
  assert.equal(isCorrectAnswer('Kennedy', kennedy), true);

  const brasilia = QUESTIONS['world-capitals'][4];
  assert.equal(isCorrectAnswer('Brasilia', brasilia), true);

  assert.equal(isCorrectAnswer('Bad Romance', QUESTIONS['pop-girl-songs'][4]), true);
  assert.equal(isCorrectAnswer('A&F', QUESTIONS['sweatshirt-brands'][2]), true);
  assert.equal(isCorrectAnswer('Abercrombie and Fitch', QUESTIONS['sweatshirt-brands'][2]), true);
  assert.equal(isCorrectAnswer('Dr. Dre', QUESTIONS['black-rappers'][1]), true);
  assert.equal(isCorrectAnswer('Kendrick', QUESTIONS['black-rappers'][4]), true);
  assert.equal(isCorrectAnswer('Twitter', QUESTIONS['social-apps'][4]), true);
  assert.equal(isCorrectAnswer('Snapchat', QUESTIONS['social-apps'][1]), true);
});

test('full show flow: accounts, board limit, buzzers, typing, scoring, timers, results, and replay', async () => {
  const host = await connect();
  const created = await emit(host, 'host:create');
  assert.equal(created.ok, true);
  const { roomCode, hostKey } = created;
  const hostAuth = { roomCode, hostKey };

  // No players yet: the host cannot start.
  const noPlayers = await emit(host, 'host:startGame', hostAuth);
  assert.equal(noPlayers.ok, false);

  // Two phone accounts join and appear on the host screen.
  const phone1 = await connect();
  const phone2 = await connect();
  const joined1 = await emit(phone1, 'player:join', { roomCode, name: 'Alice', avatar: 'fox' });
  assert.equal(joined1.ok, true);
  const joined2 = await emit(phone2, 'player:join', { roomCode, name: 'Bob', avatar: 'panda' });
  assert.equal(joined2.ok, true);
  let hostState = await waitForState(host, (s) => s.players.length === 2, 'two players in lobby');
  assert.deepEqual(
    hostState.players.map((p) => [p.name, p.avatar, p.connected]),
    [
      ['Alice', 'fox', true],
      ['Bob', 'panda', true],
    ],
  );

  // Duplicate names are rejected; bad rooms and bad host keys are rejected.
  const dupPhone = await connect();
  const dup = await emit(dupPhone, 'player:join', { roomCode, name: 'alice', avatar: 'cat' });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'NAME_TAKEN');
  const missing = await emit(dupPhone, 'player:join', { roomCode: 'ZZZZ', name: 'Eve', avatar: 'cat' });
  assert.equal(missing.code, 'ROOM_NOT_FOUND');
  const badHost = await emit(phone1, 'host:startGame', { roomCode, hostKey: 'not-the-host' });
  assert.equal(badHost.ok, false);
  assert.equal(badHost.code, 'HOST_ONLY');

  // Host adds 6 categories; a 7th is rejected. A player adds a replacement.
  const firstSix = ['world-capitals', 'us-presidents', 'science-lab', 'space', 'movie-classics', 'music-hits'];
  for (const categoryId of firstSix) {
    const added = await emit(host, 'host:addCategory', { ...hostAuth, categoryId });
    assert.equal(added.ok, true);
  }
  hostState = await waitForState(host, (s) => s.categories.length === 6, 'six categories');
  const seventh = await emit(host, 'host:addCategory', { ...hostAuth, categoryId: 'animals' });
  assert.equal(seventh.ok, false);
  assert.equal(seventh.code, 'BOARD_FULL');
  const playerSeventh = await emit(phone1, 'player:addCategory', { categoryId: 'animals' });
  assert.equal(playerSeventh.code, 'BOARD_FULL');

  // Players cannot remove a host pick, but the host can. A player pick belongs to that player.
  assert.equal((await emit(phone1, 'player:removeCategory', { categoryId: 'music-hits' })).code, 'NOT_YOURS');
  assert.equal((await emit(host, 'host:removeCategory', { ...hostAuth, categoryId: 'music-hits' })).ok, true);
  assert.equal((await emit(phone1, 'player:addCategory', { categoryId: 'music-hits' })).ok, true);
  hostState = await waitForState(host, (s) => s.categories.length === 6 && s.categories[5]?.addedBy === joined1.playerId, 'player-added category');
  assert.equal((await emit(phone2, 'player:removeCategory', { categoryId: 'music-hits' })).code, 'NOT_YOURS');
  assert.equal((await emit(phone1, 'player:removeCategory', { categoryId: 'music-hits' })).ok, true);
  assert.equal((await emit(phone2, 'player:addCategory', { categoryId: 'music-hits' })).ok, true);
  hostState = await waitForState(host, (s) => s.categories.length === 6 && s.categories[5]?.addedBy === joined2.playerId, 'second player-added category');

  const started = await emit(host, 'host:startGame', hostAuth);
  assert.equal(started.ok, true);
  hostState = await waitForState(host, (s) => s.status === 'playing', 'game start');
  assert.equal(hostState.categories.length, 6);

  // ---- Clue 1: reading, then buzzing, first buzz wins, wrong then right ----
  assert.equal((await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'world-capitals', qIdx: 0 })).ok, true);
  hostState = await waitForState(host, (s) => s.active?.phase === 'reading', 'reading phase');
  assert.equal(hostState.active.clue, 'This city on the Seine is the capital of France.');
  assert.equal(hostState.active.answer, undefined, 'answer is hidden on the host screen while reading');

  const readState = await waitForState(phone1, (s) => s.active?.phase === 'reading', 'phone sees reading');
  assert.equal(readState.active.answer, undefined, 'answer is never sent to phones while reading');
  const earlyBuzz = await emit(phone1, 'player:buzz');
  assert.equal(earlyBuzz.ok, false);
  assert.equal(earlyBuzz.code, 'BUZZ_CLOSED', 'players cannot buzz before the clue finishes being read');

  assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
  await waitForState(phone1, (s) => s.active?.phase === 'buzzing', 'buzzers open');
  const hiddenBuzzState = await waitForState(phone2, (s) => s.active?.phase === 'buzzing', 'player 2 sees buzzers open');
  assert.equal(hiddenBuzzState.active.answer, undefined, 'answer stays secret while buzzing');

  // Two phones tap at about the same time. The server accepts exactly one.
  const [buzz1, buzz2] = await Promise.all([emit(phone1, 'player:buzz'), emit(phone2, 'player:buzz')]);
  const winner = buzz1.ok ? { id: joined1.playerId, phone: phone1, other: phone2 } : { id: joined2.playerId, phone: phone2, other: phone1 };
  assert.equal([buzz1.ok, buzz2.ok].filter(Boolean).length, 1, 'only one player wins the buzz');
  assert.equal([buzz1.ok, buzz2.ok].includes(false), true);
  hostState = await waitForState(host, (s) => s.active?.phase === 'answering', 'answering phase');
  assert.equal(hostState.active.buzzedPlayerId, winner.id);
  assert.equal(hostState.active.answer, undefined, 'answer stays hidden while the player types');
  const answeredState = await waitForState(winner.other, (s) => s.active?.phase === 'answering', 'other phone sees waiting');
  assert.equal(answeredState.active.answer, undefined);

  // Only the buzzed player can submit.
  const steal = await emit(winner.other, 'player:answer', { text: 'Paris' });
  assert.equal(steal.ok, false);
  assert.equal(steal.code, 'NOT_YOUR_TURN');
  const wrong = await emit(winner.phone, 'player:answer', { text: 'Lyon' });
  assert.equal(wrong.ok, true);
  assert.equal(wrong.correct, false);
  hostState = await waitForState(host, (s) => s.active?.phase === 'buzzing', 'buzzers reopen after wrong answer');
  assert.equal(hostState.active.lastOutcome.type, 'wrong');
  assert.ok(hostState.active.lockedOut.includes(winner.id));
  assert.equal(hostState.active.answer, undefined);

  // The wrong player is locked out; the other player can now buzz and score.
  const lockedOut = await emit(winner.phone, 'player:buzz');
  assert.equal(lockedOut.code, 'LOCKED_OUT');
  const secondBuzz = await emit(winner.other, 'player:buzz');
  assert.equal(secondBuzz.ok, true);
  const correct = await emit(winner.other, 'player:answer', { text: 'What is Paris?' });
  assert.equal(correct.ok, true);
  assert.equal(correct.correct, true);
  const revealState = await waitForState(host, (s) => s.active?.phase === 'revealed', 'clue 1 revealed');
  assert.equal(revealState.active.answer, 'Paris');
  assert.equal(revealState.active.lastOutcome.type, 'correct');
  assert.equal(revealState.active.lastOutcome.points, 100);
  const otherId = winner.other === phone2 ? joined2.playerId : joined1.playerId;
  assert.equal(revealState.players.find((p) => p.id === otherId).score, 100);
  assert.equal(revealState.players.find((p) => p.id === winner.id).score, 0);

  assert.equal((await emit(phone1, 'player:addCategory', { categoryId: 'animals' })).code, 'NOT_IN_LOBBY');
  assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);

  // ---- The winner of the last clue gets the next pick for a short window ----
  const scoringPhone = winner.other;
  const scoringPlayer = scoringPhone === phone2 ? joined2 : joined1;
  const scoringName = scoringPhone === phone2 ? 'Bob' : 'Alice';
  hostState = await waitForState(
    host,
    (s) => s.status === 'playing' && s.active === null && s.selection?.chooserId === scoringPlayer.playerId,
    'winner gets the next pick',
  );
  assert.ok(hostState.used.includes('world-capitals:0'));
  const pickWindow = hostState.selection.endsAt - hostState.serverNow;
  assert.ok(pickWindow > 500 && pickWindow <= 700, `pick window should be about 700ms in tests, got ${pickWindow}`);
  const hostTooSoon = await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'world-capitals', qIdx: 1 });
  assert.equal(hostTooSoon.ok, false);
  assert.equal(hostTooSoon.code, 'WAIT_FOR_CHOOSER', 'the host waits while the winner picks');
  const intruderPick = await emit(winner.phone, 'player:selectClue', { categoryId: 'world-capitals', qIdx: 1 });
  assert.equal(intruderPick.ok, false);
  assert.equal(intruderPick.code, 'NOT_YOUR_PICK', 'only the last winner can pick');
  const pickEndsAt = hostState.selection.endsAt;
  const waitStarted = Date.now();
  const afterPickWindow = await waitForState(
    host,
    (s) => s.status === 'playing' && s.active === null && s.selection === null,
    'pick countdown ends',
  );
  const waited = Date.now() - waitStarted;
  assert.ok(
    waited <= Math.max(0, pickEndsAt - waitStarted) + 400,
    'the pick countdown ends close to its server deadline',
  );
  assert.ok(Date.now() >= pickEndsAt - 20, 'the pick countdown does not end early');
  assert.equal(afterPickWindow.selection, null);
  const latePick = await emit(scoringPhone, 'player:selectClue', { categoryId: 'world-capitals', qIdx: 1 });
  assert.equal(latePick.code, 'PICK_CLOSED', 'a pick after the countdown is rejected');

  // ---- Clue 2: a disconnect and rejoin keeps the same account and score ----
  scoringPhone.disconnect();
  await waitForState(host, (s) => s.players.find((p) => p.id === scoringPlayer.playerId)?.connected === false, 'player offline');
  const otherConnectedPhone = phone1 === scoringPhone ? phone2 : phone1;
  const returning = await connect();
  const rejoined = await emit(returning, 'player:join', { roomCode, playerKey: scoringPlayer.playerKey, name: scoringName, avatar: 'wolf' });
  assert.equal(rejoined.ok, true);
  assert.equal(rejoined.playerId, scoringPlayer.playerId);
  assert.equal(rejoined.state.players.find((p) => p.id === scoringPlayer.playerId).score, 100);
  await waitForState(host, (s) => s.players.find((p) => p.id === scoringPlayer.playerId)?.connected === true, 'player back online');

  // ---- Clue 3: nobody buzzes, the buzz timer reveals the answer ----
  assert.equal((await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'world-capitals', qIdx: 1 })).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'reading', 'clue 3 reading');
  assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'buzzing', 'clue 3 buzzing');
  const nobodyState = await waitForState(host, (s) => s.active?.phase === 'revealed', 'buzz window timeout', 3000);
  assert.equal(nobodyState.active.lastOutcome.type, 'nobody');
  assert.equal(nobodyState.active.answer, 'Tokyo');
  assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);
  await waitForState(host, (s) => s.status === 'playing' && s.active === null, 'after clue 3');

  // ---- Clue 4: a player times out while answering; the other player gets the rebound ----
  assert.equal((await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'world-capitals', qIdx: 2 })).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'reading', 'clue 4 reading');
  assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'buzzing', 'clue 4 buzzing');
  const firstBuzz = await emit(otherConnectedPhone, 'player:buzz');
  assert.equal(firstBuzz.ok, true);
  await waitForState(host, (s) => s.active?.phase === 'answering', 'clue 4 answering');
  const timeoutState = await waitForState(host, (s) => s.active?.phase === 'buzzing', 'answer timeout', 3000);
  assert.equal(timeoutState.active.lastOutcome.type, 'timeout');
  assert.ok(timeoutState.active.lockedOut.includes(joined1.playerId));
  const rebound = await emit(returning, 'player:buzz');
  assert.equal(rebound.ok, true);
  const lastChance = await emit(returning, 'player:answer', { text: 'Sydney' });
  assert.equal(lastChance.ok, true);
  assert.equal(lastChance.correct, false);
  const exhausted = await waitForState(host, (s) => s.active?.phase === 'revealed', 'all players wrong');
  assert.equal(exhausted.active.lastOutcome.type, 'wrong');
  assert.equal(exhausted.active.answer, 'Canberra');
  assert.equal(exhausted.players.find((p) => p.id === scoringPlayer.playerId).score, 100);
  const nonScoringId = otherConnectedPhone === phone2 ? joined2.playerId : joined1.playerId;
  assert.equal(exhausted.players.find((p) => p.id === nonScoringId).score, 0);
  assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);
  await waitForState(host, (s) => s.status === 'playing' && s.active === null, 'after clue 4');

  // ---- Clue 5: the host can open buzzers manually and reveal without a buzz ----
  assert.equal((await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'world-capitals', qIdx: 3 })).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'reading', 'clue 5 reading');
  assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'buzzing', 'clue 5 buzzing');
  assert.equal((await emit(host, 'host:reveal', hostAuth)).ok, true);
  const revealedByHost = await waitForState(host, (s) => s.active?.phase === 'revealed', 'host reveal');
  assert.equal(revealedByHost.active.answer, 'Ottawa');
  assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);
  await waitForState(
    host,
    (s) => s.status === 'playing' && s.active === null && s.selection === null,
    'after clue 5',
  );

  // ---- Clue 6: the winner picks the next clue from their phone ----
  assert.equal(
    (await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'world-capitals', qIdx: 4 })).ok,
    true,
  );
  await waitForState(host, (s) => s.active?.phase === 'reading', 'clue 6 reading');
  assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'buzzing', 'clue 6 buzzing');
  assert.equal((await emit(returning, 'player:buzz')).ok, true);
  const clue6Answer = await emit(returning, 'player:answer', { text: 'Brasilia' });
  assert.equal(clue6Answer.ok, true);
  assert.equal(clue6Answer.correct, true);
  await waitForState(host, (s) => s.active?.phase === 'revealed', 'clue 6 revealed');
  assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);
  await waitForState(
    host,
    (s) => s.active === null && s.selection?.chooserId === scoringPlayer.playerId,
    'clue 6 winner gets the pick',
  );
  const hostBlocked = await emit(host, 'host:startClue', { ...hostAuth, categoryId: 'us-presidents', qIdx: 0 });
  assert.equal(hostBlocked.ok, false);
  assert.equal(hostBlocked.code, 'WAIT_FOR_CHOOSER');
  const wrongPicker = await emit(otherConnectedPhone, 'player:selectClue', { categoryId: 'us-presidents', qIdx: 0 });
  assert.equal(wrongPicker.ok, false);
  assert.equal(wrongPicker.code, 'NOT_YOUR_PICK');
  const picked = await emit(returning, 'player:selectClue', { categoryId: 'us-presidents', qIdx: 0 });
  assert.equal(picked.ok, true);
  const pickedState = await waitForState(
    host,
    (s) => s.active?.categoryId === 'us-presidents' && s.active?.phase === 'reading',
    'winner-selected clue opens',
  );
  assert.equal(pickedState.selection, null, 'the pick turn clears when the chosen clue opens');
  assert.ok(pickedState.used.includes('us-presidents:0'));
  assert.equal(pickedState.players.find((p) => p.id === scoringPlayer.playerId).score, 600);
  assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'buzzing', 'picked clue buzzing');
  assert.equal((await emit(host, 'host:reveal', hostAuth)).ok, true);
  await waitForState(host, (s) => s.active?.phase === 'revealed', 'picked clue revealed');
  assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);
  await waitForState(
    host,
    (s) => s.status === 'playing' && s.active === null && s.selection === null,
    'after picked clue',
  );

  // ---- Play out the remaining clues to reach the final scores ----
  hostState = latest.get(host);
  const boardCategoryIds = hostState.categories.map((category) => category.id);
  for (const categoryId of boardCategoryIds) {
    for (let qIdx = 0; qIdx < QUESTIONS_PER_CATEGORY; qIdx += 1) {
      if (latest.get(host).used.includes(`${categoryId}:${qIdx}`)) continue;
      assert.equal((await emit(host, 'host:startClue', { ...hostAuth, categoryId, qIdx })).ok, true);
      await waitForState(host, (s) => s.active?.phase === 'reading', 'bulk reading');
      assert.equal((await emit(host, 'host:finishReading', hostAuth)).ok, true);
      await waitForState(host, (s) => s.active?.phase === 'buzzing', 'bulk buzzing');
      assert.equal((await emit(host, 'host:reveal', hostAuth)).ok, true);
      await waitForState(host, (s) => s.active?.phase === 'revealed', 'bulk revealed');
      assert.equal((await emit(host, 'host:continue', hostAuth)).ok, true);
      await waitForState(host, (s) => (s.active === null), 'bulk next');
    }
  }

  const finished = latest.get(host);
  assert.equal(finished.status, 'finished');
  assert.equal(finished.used.length, 30);
  assert.equal(finished.players.find((p) => p.id === scoringPlayer.playerId).score, 600);
  assert.equal(finished.players.find((p) => p.id === nonScoringId).score, 0);
  const phoneFinal = await waitForState(returning, (s) => s.status === 'finished', 'phone sees final scores');
  assert.equal(phoneFinal.status, 'finished');

  // A late joiner can still see the final scores.
  const latePhone = await connect();
  const lateJoin = await emit(latePhone, 'player:join', { roomCode, name: 'Latecomer', avatar: 'owl' });
  assert.equal(lateJoin.ok, true);
  assert.equal(lateJoin.state.status, 'finished');

  // Play again clears scores and the board and keeps everyone in the room.
  assert.equal((await emit(host, 'host:resetGame', hostAuth)).ok, true);
  const lobbyAgain = await waitForState(host, (s) => s.status === 'lobby', 'reset to lobby');
  assert.equal(lobbyAgain.categories.length, 0);
  assert.equal(lobbyAgain.players.length, 3);
  assert.ok(lobbyAgain.players.every((p) => p.score === 0));
});
