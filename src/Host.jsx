import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { socket } from './socket.js';
import {
  CATEGORY_BY_ID,
  CATEGORY_LIST,
  MAX_BOARD_CATEGORIES,
  QUESTIONS_PER_CATEGORY,
  VALUES,
} from '../shared/categoryList.js';
import Brand from './components/Brand.jsx';
import Avatar from './components/Avatar.jsx';
import useCountdown from './components/useCountdown.js';
import { useServerClockSync } from './serverClock.js';
import { sortedPlayers } from './components/ScoreBoard.jsx';

const HOST_SESSION_KEY = 'jeopardy-live-host-v1';
const TOTAL_CLUES = MAX_BOARD_CATEGORIES * QUESTIONS_PER_CATEGORY;

const COLUMN_ACCENTS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4'];

function readHostSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HOST_SESSION_KEY) || 'null');
    if (parsed?.roomCode && parsed?.hostKey) return parsed;
  } catch {
    // Ignore bad storage and make a fresh room.
  }
  return null;
}

function saveHostSession(session) {
  try {
    localStorage.setItem(HOST_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Private browsing may block storage. The in-memory session still works.
  }
}

export default function Host() {
  useServerClockSync();
  const [state, setState] = useState(null);
  const [connected, setConnected] = useState(socket.connected);
  const [toast, setToast] = useState('');
  const [joinBase, setJoinBase] = useState(null);
  const sessionRef = useRef(readHostSession());
  const toastTimerRef = useRef(null);
  const audioRef = useRef(null);
  const lastBuzzRef = useRef('');

  const showToast = (message) => {
    if (!message) return;
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3600);
  };

  // The server only gives us a phone link after it verifies that the link works.
  // Poll it so the QR code follows a public link if it changes, and never shows
  // a stale or private address. When no share link is configured, use this origin.
  useEffect(() => {
    let cancelled = false;

    const refreshConfig = async () => {
      try {
        const response = await fetch('/api/config', { cache: 'no-store' });
        if (!response.ok) return;
        const config = await response.json();
        if (cancelled) return;
        if (typeof config?.publicUrl === 'string' && /^https?:\/\//i.test(config.publicUrl)) {
          setJoinBase(config.publicUrl.replace(/\/+$/, ''));
        } else if (config?.shareConfigured) {
          // A public link is configured but it is not ready yet. Keep the QR in
          // its loading state instead of falling back to a private preview URL.
          setJoinBase(null);
        } else {
          setJoinBase(window.location.origin);
        }
      } catch {
        // Keep the last good link and try again on the next poll.
      }
    };

    refreshConfig();
    const interval = window.setInterval(refreshConfig, 8000);
    const handleVisible = () => {
      if (document.visibilityState === 'visible') refreshConfig();
    };
    window.addEventListener('focus', refreshConfig);
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshConfig);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const createRoom = () => {
      socket.emit('host:create', {}, (res) => {
        if (cancelled) return;
        if (!res?.ok) {
          showToast(res?.message || 'Could not create a room. Refresh and try again.');
          return;
        }
        const session = { roomCode: res.roomCode, hostKey: res.hostKey };
        sessionRef.current = session;
        saveHostSession(session);
        setState(res.state);
        setConnected(true);
      });
    };

    const handleConnect = () => {
      if (cancelled) return;
      setConnected(true);
      const existing = sessionRef.current;
      if (!existing) {
        createRoom();
        return;
      }
      socket.emit('host:rejoin', existing, (res) => {
        if (cancelled) return;
        if (res?.ok) {
          setState(res.state);
        } else {
          // The old room expired or the server restarted. Open a fresh room.
          sessionRef.current = null;
          try {
            localStorage.removeItem(HOST_SESSION_KEY);
          } catch {
            // no-op
          }
          createRoom();
        }
      });
    };

    const handleDisconnect = () => setConnected(false);
    const handleState = (nextState) => setState(nextState);

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('state', handleState);
    if (socket.connected) handleConnect();

    return () => {
      cancelled = true;
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('state', handleState);
      window.clearTimeout(toastTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The host computer reads each clue aloud. Buzzers open only when speech ends.
  useEffect(() => {
    const active = state?.active;
    if (!active || active.phase !== 'reading') return undefined;

    let finished = false;
    let fallbackTimer = null;

    const finishReading = () => {
      if (finished) return;
      finished = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      if (!sessionRef.current) return;
      socket.emit('host:finishReading', sessionRef.current, () => {});
    };

    const wordCount = active.clue.trim().split(/\s+/).length;
    const fallbackMs = Math.min(20_000, Math.max(5_000, wordCount * 480 + 1_800));
    fallbackTimer = window.setTimeout(finishReading, fallbackMs);

    if ('speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined') {
      try {
        window.speechSynthesis.cancel();
        const utterance = new window.SpeechSynthesisUtterance(active.clue);
        utterance.lang = 'en-US';
        utterance.rate = 0.95;
        utterance.pitch = 1;
        const voices = window.speechSynthesis.getVoices();
        const preferred =
          voices.find(
            (voice) =>
              /^en[-_]US/i.test(voice.lang) &&
              /google|samantha|alex|aria|jenny|guy|natural/i.test(voice.name),
          ) || voices.find((voice) => /^en/i.test(voice.lang));
        if (preferred) utterance.voice = preferred;
        utterance.onend = finishReading;
        utterance.onerror = finishReading;
        window.speechSynthesis.speak(utterance);
      } catch {
        // The fallback timer above still opens the buzzers.
      }
    }

    return () => {
      finished = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      try {
        window.speechSynthesis?.cancel();
      } catch {
        // no-op
      }
    };
  }, [state?.active?.id, state?.active?.phase]);

  // A short game-show buzzer on the big screen when someone wins the buzz.
  useEffect(() => {
    const active = state?.active;
    if (active?.phase !== 'answering' || !active.buzzedPlayerId) return;
    const key = `${active.id}:${active.buzzedPlayerId}`;
    if (lastBuzzRef.current === key) return;
    lastBuzzRef.current = key;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioRef.current) audioRef.current = new Ctx();
      const ctx = audioRef.current;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const start = ctx.currentTime;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sawtooth';
      oscillator.frequency.setValueAtTime(196, start);
      oscillator.frequency.setValueAtTime(147, start + 0.14);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.11, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.36);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.38);
    } catch {
      // Sound is a bonus; the game works without it.
    }
  }, [state?.active?.id, state?.active?.buzzedPlayerId, state?.active?.phase]);

  const withHost = (event, payload = {}, options = {}) =>
    new Promise((resolve) => {
      const credentials = sessionRef.current;
      if (!credentials) {
        resolve({ ok: false, message: 'No room yet.' });
        return;
      }
      socket.timeout(7000).emit(event, { ...credentials, ...payload }, (err, res) => {
        if (err) {
          if (!options.silent) showToast('The connection is slow. Try that again.');
          resolve({ ok: false, message: 'timeout' });
          return;
        }
        if (!res?.ok) {
          if (!options.silent) showToast(res?.message || 'Something went wrong.');
          resolve(res || { ok: false });
          return;
        }
        resolve(res);
      });
    });

  const addCategory = (categoryId) => withHost('host:addCategory', { categoryId });
  const removeCategory = (categoryId) => withHost('host:removeCategory', { categoryId });
  const startGame = () => withHost('host:startGame');
  const startClue = (categoryId, qIdx) => withHost('host:startClue', { categoryId, qIdx });
  const reveal = () => withHost('host:reveal');
  const nextClue = () => withHost('host:continue');
  const playAgain = () => withHost('host:resetGame');

  const finishReadingNow = () => {
    if (!sessionRef.current) return;
    withHost('host:finishReading', {}, { silent: true });
  };

  const endGame = () => {
    const confirmed = window.confirm('End this game and return everyone to the lobby? All scores will be cleared.');
    if (confirmed) withHost('host:resetGame');
  };

  return (
    <>
      {!state ? (
        <HostLoading connected={connected} />
      ) : state.status === 'lobby' ? (
        <HostLobby
          state={state}
          connected={connected}
          joinBase={joinBase}
          addCategory={addCategory}
          removeCategory={removeCategory}
          startGame={startGame}
        />
      ) : state.status === 'playing' && !state.active ? (
        <HostBoard state={state} connected={connected} startClue={startClue} endGame={endGame} />
      ) : state.status === 'playing' && state.active ? (
        <HostClue
          state={state}
          connected={connected}
          finishReadingNow={finishReadingNow}
          reveal={reveal}
          nextClue={nextClue}
        />
      ) : (
        <HostFinal state={state} connected={connected} playAgain={playAgain} />
      )}
      {!connected && state && (
        <div className="reconnect-banner" role="status">
          Reconnecting to the game…
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function HostLoading({ connected }) {
  return (
    <div className="host-shell loading-shell">
      <Brand />
      <div className="loading-box">
        <div className="spinner" aria-hidden="true" />
        <p>Setting up your game show…</p>
        <small>{connected ? `Opening a room and loading ${CATEGORY_LIST.length * QUESTIONS_PER_CATEGORY} clues.` : 'Connecting to the game server…'}</small>
      </div>
    </div>
  );
}

function HostLobby({ state, connected, joinBase, addCategory, removeCategory, startGame }) {
  const [starting, setStarting] = useState(false);
  const selected = new Set(state.categories.map((category) => category.id));
  const full = selected.size >= MAX_BOARD_CATEGORIES;
  const connectedPlayers = state.players.filter((player) => player.connected).length;
  const canStart = selected.size === MAX_BOARD_CATEGORIES && connectedPlayers > 0 && !starting;
  const joinUrl = joinBase ? `${joinBase.replace(/\/+$/, '')}/play?room=${state.roomCode}` : null;

  const toggleCategory = (categoryId) => {
    if (selected.has(categoryId)) removeCategory(categoryId);
    else addCategory(categoryId);
  };

  const handleStart = async () => {
    setStarting(true);
    await startGame();
    setStarting(false);
  };

  return (
    <div className="host-shell lobby-shell">
      <header className="host-topbar">
        <Brand />
        <div className="topbar-right">
          <span className={`status-pill ${connected ? 'is-live' : 'is-offline'}`}>
            <i />
            {connected ? 'Live' : 'Reconnecting'}
          </span>
        </div>
      </header>

      <main className="lobby-grid">
        <section className="panel join-panel">
          <div className="eyebrow">SCAN TO PLAY</div>
          <h1 className="join-title">
            Grab your phone.
            <br />
            <span>Join the show.</span>
          </h1>
          <p className="join-copy">
            No app needed. Scan the code, create your contestant account, and help pick the categories for the
            board.
          </p>
          <div className="join-row">
            <div className="qr-card">
              {joinUrl ? (
                <QRCodeSVG
                  value={joinUrl}
                  size={188}
                  bgColor="#ffffff"
                  fgColor="#07102b"
                  level="M"
                  marginSize={1}
                  title="Scan to join the game"
                />
              ) : (
                <div className="qr-loading" role="status">
                  <div className="spinner" aria-hidden="true" />
                  <span>Preparing the phone link…</span>
                </div>
              )}
            </div>
            <div className="join-code-block">
              <div className="field-label">ROOM CODE</div>
              <div className="room-code-big">{state.roomCode}</div>
              <div className="join-url">
                {joinUrl ? joinUrl.replace(/^https?:\/\//, '') : 'Preparing the phone link…'}
              </div>
              <p className="join-note">Open the camera on your phone, point it at the code, and tap the link.</p>
            </div>
          </div>
        </section>

        <section className="panel players-panel">
          <div className="panel-heading">
            <h2>Contestants</h2>
            <span className="count-pill">
              {connectedPlayers} {connectedPlayers === 1 ? 'player' : 'players'} ready
            </span>
          </div>
          {state.players.length === 0 ? (
            <div className="empty-players">
              <div className="empty-orbit" aria-hidden="true">
                <span>📱</span>
              </div>
              <h3>Waiting for the first contestant…</h3>
              <p>Their name and profile picture will pop up here as soon as they join.</p>
            </div>
          ) : (
            <div className="player-card-grid">
              {state.players.map((player) => (
                <div
                  key={player.id}
                  className={`player-card ${player.connected ? '' : 'is-offline'} ${
                    state.categories.some((category) => category.addedBy === player.id) ? 'has-pick' : ''
                  }`}
                >
                  <Avatar avatarId={player.avatar} size="lg" />
                  <div className="player-card-name">{player.name}</div>
                  <div className="player-card-meta">
                    {player.connected ? (
                      state.categories.some((category) => category.addedBy === player.id) ? (
                        <span className="pick-tag">Picked a category</span>
                      ) : (
                        <span>Ready to play</span>
                      )
                    ) : (
                      <span>Offline</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel builder-panel">
          <div className="panel-heading builder-heading">
            <div>
              <h2>Build the board</h2>
              <p>
                Pick 6 of {CATEGORY_LIST.length} categories. Players can add categories from their phones too. Only 6 go on the board.
              </p>
            </div>
            <span className={`count-pill ${full ? 'is-complete' : ''}`}>{selected.size}/6 selected</span>
          </div>

          <div className="board-slots" aria-label="Selected categories">
            {Array.from({ length: MAX_BOARD_CATEGORIES }, (_, index) => {
              const item = state.categories[index];
              const category = item ? CATEGORY_BY_ID[item.id] : null;
              return (
                <div
                  key={index}
                  className={`board-slot ${category ? 'is-filled' : ''}`}
                  style={category ? { '--slot-accent': COLUMN_ACCENTS[index] } : undefined}
                >
                  {category ? (
                    <>
                      <span className="slot-icon">{category.icon}</span>
                      <span className="slot-name">{category.name}</span>
                      <button
                        type="button"
                        className="slot-remove"
                        onClick={() => removeCategory(category.id)}
                        aria-label={`Remove ${category.name}`}
                      >
                        ×
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="slot-number">{index + 1}</span>
                      <span className="slot-empty">Empty slot</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div className="category-picker host-category-picker">
            {CATEGORY_LIST.map((category) => {
              const isSelected = selected.has(category.id);
              const blocked = full && !isSelected;
              return (
                <button
                  key={category.id}
                  type="button"
                  className={`category-chip ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => toggleCategory(category.id)}
                  disabled={blocked}
                  aria-pressed={isSelected}
                  title={blocked ? 'The board is full. Remove a category first.' : category.name}
                >
                  <span className="chip-icon" aria-hidden="true">
                    {category.icon}
                  </span>
                  <span className="chip-name">{category.name}</span>
                  {isSelected && (
                    <span className="chip-check" aria-hidden="true">
                      ✓
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="host-lobby-footer">
        <div className="start-summary">
          <div className={`summary-dot ${selected.size === 6 ? 'is-ready' : ''}`} />
          <div>
            <strong>
              {selected.size === 6 ? 'Board is ready!' : `${6 - selected.size} more ${6 - selected.size === 1 ? 'category' : 'categories'} needed`}
            </strong>
            <span>
              {connectedPlayers === 0
                ? 'Waiting for at least one player to join.'
                : `${connectedPlayers} ${connectedPlayers === 1 ? 'player is' : 'players are'} ready to buzz in.`}
            </span>
          </div>
        </div>
        <button type="button" className="btn btn-gold btn-xl" disabled={!canStart} onClick={handleStart}>
          {starting ? 'Starting…' : 'Start the game'}
          <span aria-hidden="true">→</span>
        </button>
      </footer>
    </div>
  );
}

function HostBoard({ state, connected, startClue, endGame }) {
  const categories = state.categories.map((item) => CATEGORY_BY_ID[item.id]);
  const used = new Set(state.used);
  const cluesLeft = TOTAL_CLUES - state.used.length;
  const selection = state.selection || null;
  const chooser = selection ? state.players.find((player) => player.id === selection.chooserId) : null;
  const selectionRemaining = useCountdown(selection?.endsAt ?? null, state.serverNow);
  const waitingForChooser = Boolean(selection);

  return (
    <div className="host-shell game-shell">
      <header className="game-topbar">
        <Brand compact />
        <div className="game-topbar-center">
          <span className="room-chip">ROOM {state.roomCode}</span>
          <span className="clues-left">{cluesLeft} clues left</span>
        </div>
        <div className="topbar-right">
          <span className={`status-pill ${connected ? 'is-live' : 'is-offline'}`}>
            <i />
            {connected ? 'Live' : 'Reconnecting'}
          </span>
          <button type="button" className="btn btn-ghost btn-small" onClick={endGame}>
            End game
          </button>
        </div>
      </header>

      <main className="board-main">
        <div className="board" style={{ '--board-cols': categories.length }}>
          {categories.map((category, columnIndex) => (
            <div className="board-column" key={category.id}>
              <div className="board-category" style={{ '--cat-accent': COLUMN_ACCENTS[columnIndex] }}>
                <span className="board-category-icon" aria-hidden="true">
                  {category.icon}
                </span>
                <span>{category.name}</span>
              </div>
              {VALUES.map((value, qIdx) => {
                const isUsed = used.has(`${category.id}:${qIdx}`);
                return (
                  <button
                    key={value}
                    type="button"
                    className={`board-cell ${isUsed ? 'is-used' : ''} ${
                      waitingForChooser && !isUsed ? 'is-waiting' : ''
                    }`}
                    style={{ '--cat-accent': COLUMN_ACCENTS[columnIndex] }}
                    disabled={isUsed || waitingForChooser}
                    onClick={() => startClue(category.id, qIdx)}
                    aria-label={
                      isUsed
                        ? `${category.name} for $${value}, already played`
                        : waitingForChooser
                          ? `${category.name} for $${value}, waiting for ${chooser?.name || 'the last winner'} to pick`
                          : `${category.name} for $${value}`
                    }
                  >
                    {!isUsed && <span className="cell-value">${value}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </main>

      <footer className="game-footer">
        {selection ? (
          <div className="turn-banner" role="status">
            {chooser && <Avatar avatarId={chooser.avatar} size="sm" />}
            <div className="turn-banner-copy">
              <strong>{chooser?.name || 'The last winner'} won the last clue!</strong>
              <span>Picking the next clue on their phone. The host can pick when the timer ends.</span>
            </div>
            <div
              className={`turn-count ${selectionRemaining <= 3 ? 'is-urgent' : ''}`}
              aria-label={`${selectionRemaining} seconds left to pick`}
            >
              <span>{selectionRemaining}</span>
              <small>sec</small>
            </div>
          </div>
        ) : (
          <span className="footer-tip">
            <span aria-hidden="true">👆</span> Tap a dollar amount to read the next clue. The answer stays hidden until
            someone answers or you reveal it.
          </span>
        )}
      </footer>
    </div>
  );
}

function HostClue({ state, connected, finishReadingNow, reveal, nextClue }) {
  const active = state.active;
  const category = CATEGORY_BY_ID[active.categoryId];
  const buzzPlayer = active.buzzedPlayerId
    ? state.players.find((player) => player.id === active.buzzedPlayerId)
    : null;
  const outcome = active.lastOutcome;
  const outcomePlayer =
    outcome?.playerId ? state.players.find((player) => player.id === outcome.playerId) : null;

  const timerEnd =
    active.phase === 'buzzing' ? active.buzzEndsAt : active.phase === 'answering' ? active.answerEndsAt : null;
  const remaining = useCountdown(timerEnd, state.serverNow);

  const lastMissed =
    active.phase === 'buzzing' && outcome && (outcome.type === 'wrong' || outcome.type === 'timeout')
      ? outcomePlayer
      : null;

  const isLastClue = state.used.length >= TOTAL_CLUES;

  let resultTone = 'neutral';
  let resultTitle = 'No points this time.';
  let resultLine = 'No one buzzed in with the correct answer.';
  if (outcome?.type === 'correct') {
    resultTone = 'good';
    resultTitle = 'Correct!';
    resultLine = `${outcomePlayer?.name || 'The player'} scores $${outcome.points}.`;
  } else if (outcome?.type === 'wrong') {
    resultTone = 'bad';
    resultTitle = 'Not quite.';
    resultLine = `${outcomePlayer?.name || 'The player'} answered “${outcome.text}”. No points this time.`;
  } else if (outcome?.type === 'timeout') {
    resultTone = 'bad';
    resultTitle = 'Time’s up!';
    resultLine = `${outcomePlayer?.name || 'The player'} did not answer in time. No points this time.`;
  }

  return (
    <div className={`host-shell clue-shell phase-${active.phase}`}>
      <header className="clue-topbar">
        <Brand compact />
        <div className="clue-topbar-meta">
          <span className="clue-category-pill">
            <span aria-hidden="true">{category.icon}</span> {category.name}
          </span>
          <span className="clue-value-pill">${active.value}</span>
        </div>
        <div className="topbar-right">
          <span className="room-chip">ROOM {state.roomCode}</span>
          <span className={`status-pill ${connected ? 'is-live' : 'is-offline'}`}>
            <i />
            {connected ? 'Live' : 'Offline'}
          </span>
        </div>
      </header>

      <main className="clue-stage">
        <div className="clue-board">
          <div className="clue-tag">
            {category.name} · ${active.value}
          </div>
          <p className="host-clue-text">{active.clue}</p>
        </div>

        <div className="status-stage">
          {active.phase === 'reading' && (
            <div className="reading-status">
              <div className="sound-bars" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
                <i />
              </div>
              <div>
                <h2>Reading the clue aloud…</h2>
                <p>Buzzers unlock the moment the clue finishes.</p>
              </div>
            </div>
          )}

          {active.phase === 'buzzing' && (
            <div className="buzzing-status">
              <div className={`timer-ring ${remaining <= 3 ? 'is-urgent' : ''}`}>
                <span>{remaining}</span>
                <small>sec</small>
              </div>
              <div>
                <h2>Buzzers are open!</h2>
                {lastMissed ? (
                  <p>
                    {lastMissed.name} {outcome.type === 'timeout' ? 'ran out of time' : 'missed it'}. Everyone else
                    can buzz now.
                  </p>
                ) : (
                  <p>First player to buzz on their phone gets to answer.</p>
                )}
              </div>
            </div>
          )}

          {active.phase === 'answering' && buzzPlayer && (
            <div className="answering-status">
              <Avatar avatarId={buzzPlayer.avatar} size="xl" />
              <div>
                <div className="who-buzzed">
                  <span>{buzzPlayer.name} buzzed in first!</span>
                  <strong>{`${remaining}s`}</strong>
                </div>
                <h2>Typing an answer on their phone…</h2>
                <p>Correct answers are worth ${active.value}.</p>
              </div>
            </div>
          )}

          {active.phase === 'revealed' && (
            <div className={`revealed-status tone-${resultTone}`}>
              {outcomePlayer && <Avatar avatarId={outcomePlayer.avatar} size="lg" />}
              <div className="revealed-copy">
                <h2>{resultTitle}</h2>
                <p>{resultLine}</p>
              </div>
              <div className="answer-card">
                <span>Correct answer</span>
                <strong>{active.answer}</strong>
              </div>
            </div>
          )}
        </div>
      </main>

      <footer className="clue-controls">
        {active.phase === 'reading' && (
          <>
            <span className="footer-tip">The host computer reads the clue aloud. This button is only a backup.</span>
            <button type="button" className="btn btn-ghost" onClick={finishReadingNow}>
              Open buzzers now
            </button>
          </>
        )}
        {active.phase === 'buzzing' && (
          <>
            <span className="footer-tip">No buzz yet? Reveal the answer to end the clue without points.</span>
            <button type="button" className="btn btn-ghost" onClick={reveal}>
              Reveal answer
            </button>
          </>
        )}
        {active.phase === 'answering' && (
          <>
            <span className="footer-tip">The answer is typed on the player’s phone.</span>
            <span className="btn btn-disabled">Waiting for an answer…</span>
          </>
        )}
        {active.phase === 'revealed' && (
          <>
            <span className="footer-tip">
              {isLastClue ? 'That was the last clue on the board.' : 'The board updates when you continue.'}
            </span>
            <button type="button" className="btn btn-gold btn-large" onClick={nextClue}>
              {isLastClue ? 'See final scores' : 'Next clue'}
              <span aria-hidden="true">→</span>
            </button>
          </>
        )}
      </footer>
    </div>
  );
}

function HostFinal({ state, connected, playAgain }) {
  const [resetting, setResetting] = useState(false);
  const sorted = sortedPlayers(state.players);
  const topScore = sorted[0]?.score ?? 0;
  const podium = sorted.slice(0, 3);
  const rest = sorted.slice(3);
  const winners = topScore > 0 ? sorted.filter((player) => player.score === topScore) : [];

  let championLine = 'No points on the board this time. Rematch, anyone?';
  if (winners.length === 1) championLine = `${winners[0].name} takes the crown with $${topScore.toLocaleString('en-US')}!`;
  else if (winners.length > 1) {
    championLine = `${winners.map((player) => player.name).join(' & ')} share the crown with $${topScore.toLocaleString('en-US')}!`;
  }

  const confetti = Array.from({ length: 44 }, (_, index) => ({
    left: `${(index * 37 + 9) % 100}%`,
    delay: `${(index % 11) * 0.32}s`,
    duration: `${2.8 + (index % 6) * 0.42}s`,
    color: ['#f6c453', '#4d8dff', '#ff5d6c', '#5fe0a4', '#ffffff', '#c084fc'][index % 6],
    rotate: `${(index * 53) % 360}deg`,
    width: `${6 + (index % 4) * 2}px`,
  }));

  const handlePlayAgain = async () => {
    setResetting(true);
    await playAgain();
    setResetting(false);
  };

  return (
    <div className="host-shell final-shell">
      <div className="confetti" aria-hidden="true">
        {confetti.map((piece, index) => (
          <i
            key={index}
            style={{
              left: piece.left,
              animationDelay: piece.delay,
              animationDuration: piece.duration,
              background: piece.color,
              width: piece.width,
              transform: `rotate(${piece.rotate})`,
            }}
          />
        ))}
      </div>

      <header className="final-topbar">
        <Brand compact />
        <div className="topbar-right">
          <span className="room-chip">ROOM {state.roomCode}</span>
          <span className={`status-pill ${connected ? 'is-live' : 'is-offline'}`}>
            <i />
            {connected ? 'Live' : 'Offline'}
          </span>
        </div>
      </header>

      <main className="final-main">
        <div className="final-heading">
          <div className="eyebrow">FINAL SCORES</div>
          <h1>That’s a wrap!</h1>
          <p>{championLine}</p>
        </div>

        {podium.length > 0 && (
          <div className={`podium-grid podium-count-${podium.length}`}>
            {podium.map((player, index) => {
              const place = index + 1;
              const isChampion = topScore > 0 && player.score === topScore;
              return (
                <div key={player.id} className={`podium-card place-${place}`}>
                  {isChampion && (
                    <div className="podium-crown" aria-label="Champion">
                      👑
                    </div>
                  )}
                  <Avatar avatarId={player.avatar} size={place === 1 ? 'xl' : 'lg'} />
                  <div className="podium-name">{player.name}</div>
                  <div className="podium-score">${player.score.toLocaleString('en-US')}</div>
                  <div className="podium-step">
                    <span>{place === 1 ? '1st' : place === 2 ? '2nd' : '3rd'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {rest.length > 0 && (
          <ol className="final-rest">
            {rest.map((player, index) => (
              <li key={player.id}>
                <span className="final-rest-rank">{index + 4}</span>
                <Avatar avatarId={player.avatar} size="sm" />
                <span className="final-rest-name">{player.name}</span>
                <span className="final-rest-score">${player.score.toLocaleString('en-US')}</span>
              </li>
            ))}
          </ol>
        )}
      </main>

      <footer className="final-footer">
        <span className="footer-tip">Play again keeps everyone in the room. Scores reset and the board is cleared.</span>
        <button type="button" className="btn btn-gold btn-xl" onClick={handlePlayAgain} disabled={resetting}>
          {resetting ? 'Clearing the board…' : 'Play again with new categories'}
          <span aria-hidden="true">↻</span>
        </button>
      </footer>
    </div>
  );
}
