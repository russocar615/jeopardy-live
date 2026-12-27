import { useEffect, useRef, useState } from 'react';
import { socket } from './socket.js';
import { CATEGORY_BY_ID, CATEGORY_LIST, MAX_BOARD_CATEGORIES, VALUES } from '../shared/categoryList.js';
import { AVATARS, AVATAR_BY_ID, DEFAULT_AVATAR_ID } from '../shared/avatars.js';
import Brand from './components/Brand.jsx';
import Avatar from './components/Avatar.jsx';
import ScoreBoard, { sortedPlayers } from './components/ScoreBoard.jsx';
import useCountdown from './components/useCountdown.js';
import { useServerClockSync } from './serverClock.js';

const ACCOUNT_KEY = 'jeopardy-live-account-v1';
const PLAYER_SESSION_KEY = 'jeopardy-live-player-v1';

function cleanRoomCode(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 4);
}

function readAccount() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCOUNT_KEY) || 'null');
    return {
      name: typeof parsed?.name === 'string' ? parsed.name : '',
      avatar: AVATAR_BY_ID[parsed?.avatar] ? parsed.avatar : DEFAULT_AVATAR_ID,
    };
  } catch {
    return { name: '', avatar: DEFAULT_AVATAR_ID };
  }
}

function readPlayerSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PLAYER_SESSION_KEY) || 'null');
    if (parsed?.roomCode && parsed?.playerKey) return parsed;
  } catch {
    // Ignore bad storage.
  }
  return null;
}

function savePlayerSession(session) {
  try {
    localStorage.setItem(PLAYER_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Private browsing may block storage. The in-memory session still works.
  }
}

export default function Player() {
  useServerClockSync();
  const initialRoom = cleanRoomCode(new URLSearchParams(window.location.search).get('room'));
  const initialAccount = readAccount();
  const initialSession = readPlayerSession();
  const sessionRef = useRef(
    initialRoom.length === 4 && initialSession?.roomCode === initialRoom ? initialSession : null,
  );
  const accountRef = useRef(initialAccount);

  const [name, setName] = useState(initialAccount.name);
  const [avatar, setAvatar] = useState(initialAccount.avatar);
  const [roomInput, setRoomInput] = useState(initialRoom);
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [checkingSession, setCheckingSession] = useState(Boolean(sessionRef.current));
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(socket.connected);

  useEffect(() => {
    let cancelled = false;

    const attemptRejoin = (session) => {
      if (!session || cancelled) return;
      socket.emit(
        'player:join',
        {
          roomCode: session.roomCode,
          name: accountRef.current.name || 'Player',
          avatar: accountRef.current.avatar || DEFAULT_AVATAR_ID,
          playerKey: session.playerKey,
        },
        (res) => {
          if (cancelled) return;
          setCheckingSession(false);
          if (res?.ok) {
            const nextSession = {
              roomCode: res.roomCode,
              playerId: res.playerId,
              playerKey: res.playerKey,
            };
            sessionRef.current = nextSession;
            savePlayerSession(nextSession);
            setRoomInput(res.roomCode);
            setJoined(true);
            setState(res.state);
            setError('');
            setConnected(true);
            return;
          }

          sessionRef.current = null;
          try {
            localStorage.removeItem(PLAYER_SESSION_KEY);
          } catch {
            // no-op
          }
          setJoined(false);
          setState(null);
          if (res?.code === 'ROOM_NOT_FOUND') {
            setRoomInput('');
            setError('That game room has ended. Enter the new room code from the game screen to join.');
            window.history.replaceState(null, '', '/play');
          } else {
            setError(res?.message || 'Please join again.');
          }
        },
      );
    };

    const handleConnect = () => {
      if (cancelled) return;
      setConnected(true);
      if (sessionRef.current) {
        setCheckingSession(true);
        attemptRejoin(sessionRef.current);
      }
    };
    const handleDisconnect = () => setConnected(false);
    const handleState = (nextState) => {
      if (!cancelled && sessionRef.current) setState(nextState);
    };
    const handleReplaced = () => {
      if (cancelled) return;
      sessionRef.current = null;
      try {
        localStorage.removeItem(PLAYER_SESSION_KEY);
      } catch {
        // no-op
      }
      setJoined(false);
      setState(null);
      setCheckingSession(false);
      setError('This account was opened on another device. Join again here to take it back.');
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('state', handleState);
    socket.on('session:replaced', handleReplaced);
    if (socket.connected) handleConnect();

    return () => {
      cancelled = true;
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('state', handleState);
      socket.off('session:replaced', handleReplaced);
    };
  }, []);

  const handleJoin = (event) => {
    event.preventDefault();
    if (joining) return;
    const code = cleanRoomCode(roomInput);
    const cleanName = name.replace(/\s+/g, ' ').trim();

    if (cleanName.length < 2) {
      setError('Use a name with at least 2 characters.');
      return;
    }
    if (code.length !== 4) {
      setError('Enter the 4-letter room code from the game screen.');
      return;
    }
    if (!socket.connected) {
      setError('Not connected yet. Wait a moment and try again.');
      return;
    }

    setJoining(true);
    setError('');
    socket.timeout(7000).emit('player:join', { roomCode: code, name: cleanName, avatar }, (err, res) => {
      setJoining(false);
      if (err) {
        setError('The game server did not answer. Check your connection and try again.');
        return;
      }
      if (!res?.ok) {
        setError(res?.message || 'Could not join that room.');
        return;
      }

      const account = { name: cleanName, avatar };
      accountRef.current = account;
      try {
        localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
      } catch {
        // no-op
      }
      const session = { roomCode: res.roomCode, playerId: res.playerId, playerKey: res.playerKey };
      sessionRef.current = session;
      savePlayerSession(session);
      setRoomInput(res.roomCode);
      setJoined(true);
      setState(res.state);
      setError('');
      window.history.replaceState(null, '', `/play?room=${res.roomCode}`);
    });
  };

  if (joined && state) {
    return <PlayerGame state={state} meId={sessionRef.current?.playerId} />;
  }

  if (checkingSession || (joined && !state)) {
    return <PlayerBoot connected={connected} roomCode={sessionRef.current?.roomCode} />;
  }

  const selectedAvatar = AVATAR_BY_ID[avatar] ?? AVATARS[0];
  const canSubmit = connected && !joining && name.trim().length >= 2 && cleanRoomCode(roomInput).length === 4;

  return (
    <div className="account-shell">
      <header className="account-top">
        <Brand compact />
        <span className={`status-pill ${connected ? 'is-live' : 'is-offline'}`}>
          <i />
          {connected ? 'Live' : 'Connecting'}
        </span>
      </header>

      <main className="account-main">
        <div className="account-intro">
          <div className="eyebrow">{cleanRoomCode(roomInput).length === 4 ? `ROOM ${cleanRoomCode(roomInput)}` : 'CONTESTANT CHECK-IN'}</div>
          <h1>
            Make your <span>contestant account.</span>
          </h1>
          <p>Pick a profile picture and a name. Your account will pop up on the big screen with everyone else.</p>
        </div>

        <form className="account-card" onSubmit={handleJoin}>
          <fieldset className="avatar-fieldset">
            <legend>
              Choose your profile picture <span>— {selectedAvatar.label}</span>
            </legend>
            <div className="avatar-choice-grid">
              {AVATARS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`avatar-choice ${avatar === item.id ? 'is-selected' : ''}`}
                  onClick={() => setAvatar(item.id)}
                  aria-label={`${item.label} profile picture`}
                  aria-pressed={avatar === item.id}
                >
                  <Avatar avatarId={item.id} size="md" />
                </button>
              ))}
            </div>
          </fieldset>

          <div className="account-fields">
            <label className="field">
              <span>Your name</span>
              <input
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Quiz Queen"
                maxLength={16}
                autoComplete="nickname"
                autoCapitalize="words"
                enterKeyHint="next"
                required
              />
              <small>2–16 characters. This is the name on the big screen.</small>
            </label>

            <label className="field">
              <span>Room code</span>
              <input
                type="text"
                className="code-input"
                value={roomInput}
                onChange={(event) => setRoomInput(cleanRoomCode(event.target.value))}
                placeholder="ABCD"
                maxLength={4}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck="false"
                enterKeyHint="go"
                required
              />
              <small>Shown next to the QR code on the game screen.</small>
            </label>
          </div>

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-gold btn-wide btn-xl" disabled={!canSubmit}>
            {joining ? 'Joining the show…' : cleanRoomCode(roomInput).length === 4 ? `Join room ${cleanRoomCode(roomInput)}` : 'Join the game'}
            {!joining && <span aria-hidden="true">→</span>}
          </button>
          {!connected && <p className="form-note">Connecting to the game server…</p>}
          <p className="privacy-note">No password and no download. Your profile stays on this device.</p>
        </form>
      </main>
    </div>
  );
}

function PlayerBoot({ connected, roomCode }) {
  return (
    <div className="account-shell">
      <header className="account-top">
        <Brand compact />
      </header>
      <main className="account-main">
        <div className="account-card boot-card">
          <div className="spinner" aria-hidden="true" />
          <h2>{connected ? 'Finding your seat…' : 'Reconnecting to the game…'}</h2>
          <p>{roomCode ? `Room ${roomCode}` : 'Hold tight.'}</p>
        </div>
      </main>
    </div>
  );
}

function PlayerGame({ state, meId }) {
  const me = state.players.find((player) => player.id === meId);
  const [toast, setToast] = useState('');
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const toastTimerRef = useRef(null);

  const active = state.active;
  const activeId = active?.id ?? null;
  const activePhase = active?.phase ?? null;
  const selection = state.selection || null;
  const chooser = selection ? state.players.find((player) => player.id === selection.chooserId) : null;
  const timerEnd =
    active?.phase === 'buzzing' ? active.buzzEndsAt : active?.phase === 'answering' ? active.answerEndsAt : null;
  const remaining = useCountdown(timerEnd, state.serverNow);
  const selectionRemaining = useCountdown(selection?.endsAt ?? null, state.serverNow);

  useEffect(() => {
    setPicking(false);
  }, [activeId, selection?.chooserId, selection?.endsAt]);

  useEffect(() => {
    if (activePhase !== 'answering') {
      setAnswer('');
      setSubmitting(false);
    }
  }, [activeId, activePhase]);

  // Drop any lobby toast when a clue opens or changes so it cannot cover the buzzer.
  useEffect(() => {
    setToast('');
    window.clearTimeout(toastTimerRef.current);
  }, [activeId, activePhase]);

  useEffect(
    () => () => {
      window.clearTimeout(toastTimerRef.current);
    },
    [],
  );

  if (!me) {
    return (
      <div className="player-shell">
        <main className="player-main player-idle">
          <div className="idle-icon" aria-hidden="true">
            🔍
          </div>
          <h1>Seat not found</h1>
          <p>Your player is no longer in this room. Scan the QR code on the game screen to join again.</p>
        </main>
      </div>
    );
  }

  const showToast = (message) => {
    if (!message) return;
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3200);
  };

  const emitAction = (event, payload = {}, options = {}) =>
    new Promise((resolve) => {
      socket.timeout(6000).emit(event, payload, (err, res) => {
        if (err) {
          if (!options.silent) showToast('Connection slow. Try that again.');
          resolve({ ok: false, code: 'TIMEOUT' });
          return;
        }
        if (!res?.ok) {
          if (!options.silent && res?.message) showToast(res.message);
          resolve(res || { ok: false });
          return;
        }
        resolve(res);
      });
    });

  const handleCategoryClick = (category) => {
    const picked = state.categories.find((item) => item.id === category.id);
    if (picked) {
      if (picked.addedBy === me.id) {
        emitAction('player:removeCategory', { categoryId: category.id });
      } else {
        showToast('Only the player who added that category or the host can remove it.');
      }
      return;
    }
    if (state.categories.length >= MAX_BOARD_CATEGORIES) {
      showToast('The board is full. Tap a category you added to swap it.');
      return;
    }
    emitAction('player:addCategory', { categoryId: category.id });
  };

  const handleBuzz = async () => {
    const res = await emitAction('player:buzz', {}, { silent: true });
    if (!res.ok && res.message && !['BUZZ_CLOSED', 'TOO_LATE', 'LOCKED_OUT', 'NO_CLUE'].includes(res.code)) {
      showToast(res.message);
    }
  };

  const handleAnswer = async (event) => {
    event.preventDefault();
    const text = answer.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    const res = await emitAction('player:answer', { text }, { silent: true });
    if (!res.ok) {
      setSubmitting(false);
      if (res.message && !['TIME_UP', 'NOT_YOUR_TURN'].includes(res.code)) showToast(res.message);
    }
  };

  const handlePickClue = async (categoryId, qIdx) => {
    if (picking) return;
    setPicking(true);
    const res = await emitAction('player:selectClue', { categoryId, qIdx }, { silent: true });
    if (!res.ok) {
      setPicking(false);
      if (res.code === 'TIME_UP' || res.code === 'PICK_CLOSED') {
        showToast('Time is up. The host will pick the next clue.');
      } else if (res.message) {
        showToast(res.message);
      }
    }
  };

  return (
    <div className={`player-shell status-${state.status}`}>
      <header className="player-header">
        <div className="player-me">
          <Avatar avatarId={me.avatar} size="sm" />
          <div>
            <div className="player-me-name">{me.name}</div>
            <div className="player-me-score">${me.score.toLocaleString('en-US')}</div>
          </div>
        </div>
        <span className="room-chip">ROOM {state.roomCode}</span>
      </header>

      {state.status === 'lobby' && (
        <PlayerLobby state={state} me={me} onCategoryClick={handleCategoryClick} />
      )}

      {state.status === 'playing' && !active && !selection && (
        <main className="player-main player-idle">
          <div className="idle-icon" aria-hidden="true">
            🎙️
          </div>
          <h1>Get ready!</h1>
          <p>Watch the big screen. The host will pick the next clue.</p>
          <div className="player-panel">
            <h2>Scoreboard</h2>
            <ScoreBoard players={state.players} meId={me.id} />
          </div>
        </main>
      )}

      {state.status === 'playing' && !active && selection && selection.chooserId === me.id && (
        <PlayerPickBoard state={state} remaining={selectionRemaining} onPick={handlePickClue} picking={picking} />
      )}

      {state.status === 'playing' && !active && selection && selection.chooserId !== me.id && (
        <main className="player-main player-idle">
          <div className="idle-icon" aria-hidden="true">
            🎯
          </div>
          <h1>Winner picks next!</h1>
          <p>{chooser?.name || 'The last winner'} won the last clue and is choosing the next one on their phone.</p>
          <div className={`wait-timer ${selectionRemaining <= 3 ? 'is-urgent' : ''}`}>{selectionRemaining}s</div>
          <div className="player-panel">
            <h2>Scoreboard</h2>
            <ScoreBoard players={state.players} meId={me.id} />
          </div>
        </main>
      )}

      {state.status === 'playing' && active && (
        <main className={`player-main player-clue player-phase-${active.phase}`}>
          <div className="player-clue-meta">
            <span className="clue-category-pill">
              <span aria-hidden="true">{CATEGORY_BY_ID[active.categoryId].icon}</span>{' '}
              {CATEGORY_BY_ID[active.categoryId].name}
            </span>
            <span className="clue-value-pill">${active.value}</span>
          </div>

          <div className="player-clue-card">
            <p>{active.clue}</p>
          </div>

          {active.phase === 'reading' && (
            <>
              <div className="listen-block">
                <div className="listen-rings" aria-hidden="true">
                  <span>👂</span>
                </div>
                <h2>Listen closely…</h2>
                <p>The buzzers unlock when the clue finishes being read.</p>
              </div>
              <button type="button" className="buzz-btn" disabled>
                <span>BUZZ</span>
                <small>Wait for the clue to finish…</small>
              </button>
            </>
          )}

          {active.phase === 'buzzing' &&
            (active.lockedOut.includes(me.id) ? (
              <div className="locked-block">
                <div className="locked-icon" aria-hidden="true">
                  🔒
                </div>
                <h2>You’re locked out</h2>
                <p>Your answer was not correct. Sit tight for the next clue.</p>
              </div>
            ) : (
              <>
                <div className="buzz-top">
                  <span>
                    <i className="live-dot" />{' '}
                    {active.lastOutcome?.type === 'wrong' || active.lastOutcome?.type === 'timeout'
                      ? 'Another chance — buzz in now!'
                      : 'Buzzers are open!'}
                  </span>
                  <strong className={remaining <= 3 ? 'is-urgent' : ''}>{remaining}s</strong>
                </div>
                <button type="button" className="buzz-btn" onClick={handleBuzz}>
                  <span>BUZZ IN!</span>
                  <small>First to buzz answers the clue</small>
                </button>
              </>
            ))}

          {active.phase === 'answering' &&
            (active.buzzedPlayerId === me.id ? (
              <>
                <div className="your-turn">
                  <div className="turn-head">
                    <span>You buzzed in first!</span>
                    <strong className={remaining <= 5 ? 'is-urgent' : ''}>{remaining}s</strong>
                  </div>
                  <p>Type your answer and submit it before time runs out.</p>
                </div>
                <form className="answer-form" onSubmit={handleAnswer}>
                  <label className="sr-only" htmlFor="answer-input">
                    Your answer
                  </label>
                  <input
                    id="answer-input"
                    className="answer-input"
                    type="text"
                    value={answer}
                    onChange={(event) => setAnswer(event.target.value)}
                    placeholder="Type your answer…"
                    maxLength={120}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck="false"
                    enterKeyHint="send"
                    autoFocus
                    disabled={submitting}
                  />
                  <button
                    type="submit"
                    className="btn btn-gold btn-wide btn-answer"
                    disabled={!answer.trim() || submitting}
                  >
                    {submitting ? 'Sending…' : 'Submit answer'}
                  </button>
                </form>
                <p className="fineprint">Answer as a question or just type the answer. Spelling is forgiving.</p>
              </>
            ) : (
              <AnswerWaiting state={state} active={active} remaining={remaining} />
            ))}

          {active.phase === 'revealed' && (
            <PlayerReveal active={active} state={state} me={me} />
          )}
        </main>
      )}

      {state.status === 'finished' && <PlayerFinal state={state} me={me} />}

      {!socket.connected && (
        <div className="reconnect-banner" role="status">
          Reconnecting…
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function PlayerLobby({ state, me, onCategoryClick }) {
  const pickedCount = state.categories.length;
  const full = pickedCount >= MAX_BOARD_CATEGORIES;

  return (
    <main className="player-main player-lobby">
      <div className="player-heading">
        <div className="eyebrow">LOBBY · WAITING FOR THE HOST</div>
        <h1>Pick the categories</h1>
        <p>Choose from {CATEGORY_LIST.length} categories. Only 6 make the board, so pick together and pick fast.</p>
      </div>

      <div className="pick-meter">
        <div className="pick-meter-head">
          <span>Board progress</span>
          <strong>{pickedCount}/6 chosen</strong>
        </div>
        <div className="pick-dots" aria-hidden="true">
          {Array.from({ length: MAX_BOARD_CATEGORIES }, (_, index) => (
            <i key={index} className={index < pickedCount ? 'is-filled' : ''} />
          ))}
        </div>
      </div>

      {full && (
        <div className="notice-box">
          <strong>The board is full!</strong> Tap a category you added to swap it, or ask the host to change one.
        </div>
      )}

      <div className="player-category-grid">
        {CATEGORY_LIST.map((category) => {
          const picked = state.categories.find((item) => item.id === category.id);
          const mine = picked?.addedBy === me.id;
          const owner = picked && !mine ? state.players.find((player) => player.id === picked.addedBy) : null;
          const blocked = full && !picked;
          return (
            <button
              key={category.id}
              type="button"
              className={`player-category ${picked ? 'is-picked' : ''} ${mine ? 'is-mine' : ''} ${
                blocked ? 'is-blocked' : ''
              }`}
              onClick={() => onCategoryClick(category)}
              aria-pressed={Boolean(picked)}
            >
              <span className="pc-icon" aria-hidden="true">
                {category.icon}
              </span>
              <span className="pc-name">{category.name}</span>
              {picked && (
                <span className={`pc-badge ${mine ? 'mine' : ''}`}>
                  {mine ? 'Yours ✓' : owner ? `By ${owner.name}` : 'Host pick'}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <p className="fineprint">
        You can add more than one category. Tap one you added to remove it. The game starts when the host says so.
      </p>
    </main>
  );
}

function PlayerPickBoard({ state, remaining, onPick, picking }) {
  const used = new Set(state.used);
  return (
    <main className="player-main player-pick">
      <div className="pick-heading">
        <div>
          <div className="eyebrow">YOU WON THE LAST CLUE</div>
          <h1>Pick the next clue!</h1>
        </div>
        <div className={`pick-clock ${remaining <= 3 ? 'is-urgent' : ''}`} aria-label={`${remaining} seconds to pick`}>
          <strong>{remaining}</strong>
          <small>sec</small>
        </div>
      </div>
      <p className="pick-intro">Tap any dollar amount that is still open. If time runs out, the host picks.</p>
      <div className="pick-board" role="group" aria-label="Pick the next clue">
        {state.categories.map(({ id }) => {
          const category = CATEGORY_BY_ID[id];
          return (
            <section className="pick-cat" key={id}>
              <div className="pick-cat-name">
                <span aria-hidden="true">{category.icon}</span>
                {category.name}
              </div>
              <div className="pick-values">
                {VALUES.map((value, qIdx) => {
                  const isUsed = used.has(`${id}:${qIdx}`);
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`pick-value ${isUsed ? 'is-used' : ''}`}
                      disabled={isUsed || picking}
                      onClick={() => onPick(id, qIdx)}
                      aria-label={
                        isUsed
                          ? `${category.name} for $${value}, already played`
                          : `${category.name} for $${value}`
                      }
                    >
                      {isUsed ? '✓' : `$${value}`}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </main>
  );
}

function AnswerWaiting({ state, active, remaining }) {
  const buzzer = state.players.find((player) => player.id === active.buzzedPlayerId);
  return (
    <div className="waiting-block">
      {buzzer && <Avatar avatarId={buzzer.avatar} size="xl" />}
      <h2>{buzzer ? `${buzzer.name} buzzed in first!` : 'Someone buzzed in first!'}</h2>
      <p>They have a few seconds to type an answer. Stay ready for the next clue.</p>
      <div className={`wait-timer ${remaining <= 5 ? 'is-urgent' : ''}`}>{remaining}s</div>
    </div>
  );
}

function PlayerReveal({ active, state, me }) {
  const outcome = active.lastOutcome || { type: 'nobody', playerId: null, text: null, points: 0 };
  const outcomePlayer = outcome.playerId ? state.players.find((player) => player.id === outcome.playerId) : null;

  let tone = 'neutral';
  let title = 'No one buzzed in.';
  let subtitle = 'No points this time. Watch the big screen for the next clue.';

  if (outcome.type === 'correct') {
    tone = 'good';
    const isMe = outcome.playerId === me.id;
    title = isMe ? 'You got it!' : `${outcomePlayer?.name || 'A player'} got it!`;
    subtitle = isMe ? 'Those points are yours.' : `They added $${outcome.points} to their score.`;
  } else if (outcome.type === 'wrong') {
    tone = 'bad';
    const isMe = outcome.playerId === me.id;
    title = isMe ? 'Not quite!' : `${outcomePlayer?.name || 'A player'} missed it.`;
    subtitle = `They answered “${outcome.text}”. No points this time.`;
  } else if (outcome.type === 'timeout') {
    tone = 'bad';
    const isMe = outcome.playerId === me.id;
    title = isMe ? 'Time’s up!' : `${outcomePlayer?.name || 'A player'} ran out of time.`;
    subtitle = 'No points this time. Watch the big screen for the next clue.';
  }

  return (
    <>
      <div className={`result-banner tone-${tone}`}>
        {tone === 'good' && (
          <div className="points-pop" aria-hidden="true">
            +${outcome.points}
          </div>
        )}
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <div className="answer-reveal">
        <span>Correct answer</span>
        <strong>{active.answer}</strong>
      </div>
      <p className="wait-text">
        {outcome.type === 'correct' && outcome.playerId === me.id
          ? 'You won! Get ready to pick the next clue on your phone.'
          : 'Waiting for the host to continue…'}
      </p>
    </>
  );
}

function PlayerFinal({ state, me }) {
  const sorted = sortedPlayers(state.players);
  const topScore = sorted[0]?.score ?? 0;
  const rank = sorted.findIndex((player) => player.id === me.id) + 1;
  const winners = topScore > 0 ? sorted.filter((player) => player.score === topScore) : [];
  const isWinner = winners.some((player) => player.id === me.id);

  let headline = `You placed #${rank}`;
  if (isWinner) headline = winners.length > 1 ? 'You tied for first!' : 'You won!';

  let subtitle = 'No points this time, but what a game.';
  if (me.score > 0) subtitle = `You finished with $${me.score.toLocaleString('en-US')}.`;

  return (
    <main className="player-main player-final">
      <div className="final-emoji" aria-hidden="true">
        {isWinner ? '🏆' : '🎉'}
      </div>
      <div className="eyebrow">FINAL SCORES</div>
      <h1>{headline}</h1>
      <p>{subtitle}</p>
      <div className="player-panel">
        <ScoreBoard players={state.players} meId={me.id} big />
      </div>
      <p className="fineprint">
        Play again? Stay on this screen. The host will clear the board and open a new lobby.
      </p>
    </main>
  );
}
