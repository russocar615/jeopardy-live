import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import {
  CATEGORY_BY_ID,
  CATEGORY_LIST,
  MAX_BOARD_CATEGORIES,
  QUESTIONS_PER_CATEGORY,
  VALUES,
} from '../shared/categoryList.js';
import { AVATAR_BY_ID, DEFAULT_AVATAR_ID } from '../shared/avatars.js';
import QUESTIONS from './questions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 3001;

// Timing windows. The host finishes reading first; these are limits and fallbacks.
const READING_FALLBACK_MS = Number(process.env.READING_FALLBACK_MS) || 30_000;
const BUZZ_WINDOW_MS = Number(process.env.BUZZ_WINDOW_MS) || 10_000;
const ANSWER_WINDOW_MS = Number(process.env.ANSWER_WINDOW_MS) || 15_000;
const SELECTION_WINDOW_MS = Number(process.env.SELECTION_WINDOW_MS) || 7_000;
const ROOM_IDLE_MS = 6 * 60 * 60 * 1000;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function validateQuestionData() {
  const questionIds = Object.keys(QUESTIONS);
  if (questionIds.length !== CATEGORY_LIST.length) {
    throw new Error(`Expected ${CATEGORY_LIST.length} question categories, found ${questionIds.length}.`);
  }
  for (const category of CATEGORY_LIST) {
    const list = QUESTIONS[category.id];
    if (!Array.isArray(list) || list.length !== QUESTIONS_PER_CATEGORY) {
      throw new Error(`Category "${category.id}" must have exactly ${QUESTIONS_PER_CATEGORY} questions.`);
    }
    for (const [index, question] of list.entries()) {
      if (!question.clue || !question.answer || !Array.isArray(question.accept) || question.accept.length === 0) {
        throw new Error(`Question ${index + 1} in "${category.id}" is incomplete.`);
      }
    }
  }
  for (const id of questionIds) {
    if (!CATEGORY_BY_ID[id]) throw new Error(`Question category "${id}" is not in the shared category list.`);
  }
}

validateQuestionData();

const rooms = new Map();
let io;

const now = () => Date.now();
const makeKey = () => crypto.randomBytes(18).toString('hex');
const makePlayerId = () => crypto.randomBytes(6).toString('hex');

function fail(code, message) {
  return { ok: false, code, message };
}

function success(data = {}) {
  return { ok: true, ...data };
}

function reply(ack, result) {
  if (typeof ack === 'function') ack(result);
}

function cleanRoomCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value, max = 120) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Normalize a typed answer so "What is the Eiffel Tower?" and "eiffel tower" match.
 */
export function normalizeAnswer(value) {
  let text = String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  text = text.replace(/&/g, ' and ');
  text = text.replace(/['’]s\b/g, '');
  text = text.replace(/^(what|who|where|when|which)\s+(is|are|was|were)\s+/, '');
  text = text.replace(/[^a-z0-9\s]/g, ' ');
  text = text.replace(/\b(the|a|an)\b/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

export function isCorrectAnswer(typed, question) {
  const guess = normalizeAnswer(typed);
  if (!guess) return false;
  const compactGuess = guess.replace(/\s+/g, '');
  const candidates = [question.answer, ...question.accept];
  return candidates.some((candidate) => {
    const expected = normalizeAnswer(candidate);
    if (!expected) return false;
    return expected === guess || expected.replace(/\s+/g, '') === compactGuess;
  });
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function serializePlayers(room) {
  return room.players.map((player) => ({
    id: player.id,
    name: player.name,
    avatar: player.avatar,
    score: player.score,
    connected: player.connected,
  }));
}

function serializeState(room) {
  let active = null;
  if (room.active) {
    const clue = room.active;
    active = {
      id: clue.id,
      categoryId: clue.categoryId,
      qIdx: clue.qIdx,
      value: clue.value,
      clue: clue.clue,
      phase: clue.phase,
      readingEndsAt: clue.readingEndsAt,
      buzzEndsAt: clue.buzzEndsAt,
      answerEndsAt: clue.answerEndsAt,
      buzzedPlayerId: clue.buzzedPlayerId,
      lockedOut: [...clue.lockedOut],
      lastOutcome: clue.lastOutcome,
    };
    // The answer only leaves the server once the clue is revealed.
    if (clue.phase === 'revealed') active.answer = clue.answer;
  }
  return {
    roomCode: room.code,
    status: room.status,
    serverNow: now(),
    players: serializePlayers(room),
    categories: room.categories.map((category) => ({ ...category })),
    used: [...room.used],
    selection: room.selection
      ? { chooserId: room.selection.chooserId, endsAt: room.selection.endsAt }
      : null,
    active,
  };
}

function broadcast(room) {
  if (!room || !io) return;
  room.lastActivity = now();
  const state = serializeState(room);
  io.to(`host:${room.code}`).emit('state', state);
  io.to(`play:${room.code}`).emit('state', state);
}

// ---------------------------------------------------------------------------
// Room helpers
// ---------------------------------------------------------------------------

function generateRoomCode() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    let code = '';
    for (let i = 0; i < 4; i += 1) {
      code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not create a room code.');
}

function clearTimer(room, name) {
  if (room.timers[name]) {
    clearTimeout(room.timers[name]);
    room.timers[name] = null;
  }
}

function clearAllTimers(room) {
  clearTimer(room, 'reading');
  clearTimer(room, 'buzz');
  clearTimer(room, 'answer');
  clearTimer(room, 'selection');
}

function setRoomTimer(room, name, callback, delay) {
  clearTimer(room, name);
  room.timers[name] = setTimeout(() => {
    room.timers[name] = null;
    if (!rooms.has(room.code)) return;
    try {
      callback();
    } catch (error) {
      console.error('Room timer failed:', error);
    }
  }, delay);
}

function cleanupRooms() {
  const cutoff = now() - ROOM_IDLE_MS;
  for (const [code, room] of rooms) {
    const anyoneConnected = room.hostConnected || room.players.some((player) => player.connected);
    if (!anyoneConnected && room.lastActivity < cutoff) {
      clearAllTimers(room);
      rooms.delete(code);
    }
  }
}

function findRoom(code) {
  return rooms.get(cleanRoomCode(code));
}

function findHostRoom(payload) {
  const room = findRoom(payload?.roomCode);
  if (!room) return { error: fail('ROOM_NOT_FOUND', 'That game room no longer exists.') };
  if (!payload?.hostKey || payload.hostKey !== room.hostKey) {
    return { error: fail('HOST_ONLY', 'Only the game show screen can do that.') };
  }
  return { room };
}

function findPlayer(room, playerId) {
  return room.players.find((player) => player.id === playerId);
}

function getAvailablePlayers(room) {
  return room.players.filter((player) => player.connected && !room.active?.lockedOut.includes(player.id));
}

function getConnectedPlayers(room) {
  return room.players.filter((player) => player.connected);
}

// ---------------------------------------------------------------------------
// Clue flow
// ---------------------------------------------------------------------------

function revealClue(room, active, reason = 'nobody') {
  clearTimer(room, 'reading');
  clearTimer(room, 'buzz');
  clearTimer(room, 'answer');
  active.phase = 'revealed';
  active.buzzedPlayerId = null;
  active.readingEndsAt = null;
  active.buzzEndsAt = null;
  active.answerEndsAt = null;
  if (!active.lastOutcome) {
    active.lastOutcome = { type: reason, playerId: null, text: null, points: 0 };
  }
}

function scheduleBuzzTimeout(room, activeId) {
  setRoomTimer(
    room,
    'buzz',
    () => {
      const active = room.active;
      if (!active || active.id !== activeId || active.phase !== 'buzzing') return;
      revealClue(room, active, 'nobody');
      broadcast(room);
    },
    BUZZ_WINDOW_MS,
  );
}

function scheduleAnswerTimeout(room, activeId, playerId) {
  setRoomTimer(
    room,
    'answer',
    () => {
      const active = room.active;
      if (!active || active.id !== activeId || active.phase !== 'answering' || active.buzzedPlayerId !== playerId) {
        return;
      }
      handleAnswerFailure(room, active, playerId, { type: 'timeout', text: null });
      broadcast(room);
    },
    ANSWER_WINDOW_MS,
  );
}

function openBuzzers(room, activeId) {
  const active = room.active;
  if (!active || active.id !== activeId || active.phase !== 'reading') {
    return fail('NOT_READING', 'The clue is no longer being read.');
  }
  clearTimer(room, 'reading');
  active.readingEndsAt = null;

  if (getAvailablePlayers(room).length === 0) {
    revealClue(room, active, 'no_players');
    return success();
  }

  active.phase = 'buzzing';
  active.buzzEndsAt = now() + BUZZ_WINDOW_MS;
  active.lastOutcome = null;
  scheduleBuzzTimeout(room, active.id);
  return success();
}

function handleAnswerFailure(room, active, playerId, failure) {
  clearTimer(room, 'answer');
  active.buzzedPlayerId = null;
  active.answerEndsAt = null;
  if (!active.lockedOut.includes(playerId)) active.lockedOut.push(playerId);
  active.lastOutcome = {
    type: failure.type,
    playerId,
    text: failure.type === 'wrong' ? failure.text ?? '' : null,
    points: 0,
  };

  if (getAvailablePlayers(room).length > 0) {
    // Wrong answer: the buzzers reopen for everyone still eligible.
    active.phase = 'buzzing';
    active.buzzEndsAt = now() + BUZZ_WINDOW_MS;
    scheduleBuzzTimeout(room, active.id);
  } else {
    revealClue(room, active, failure.type);
  }
}

function handlePlayerLeavingClue(room, player) {
  const active = room.active;
  if (!active) return;

  if (active.phase === 'answering' && active.buzzedPlayerId === player.id) {
    handleAnswerFailure(room, active, player.id, { type: 'timeout', text: null });
    return;
  }

  if (active.phase === 'buzzing' && getAvailablePlayers(room).length === 0) {
    revealClue(room, active, 'no_players');
    return;
  }

  if (active.phase === 'reading' && getConnectedPlayers(room).length === 0) {
    revealClue(room, active, 'no_players');
  }
}

function beginSelection(room, chooserId) {
  clearTimer(room, 'selection');
  const endsAt = now() + SELECTION_WINDOW_MS;
  room.selection = { chooserId, endsAt };
  setRoomTimer(
    room,
    'selection',
    () => {
      if (!room.selection || room.selection.chooserId !== chooserId || room.selection.endsAt !== endsAt) return;
      room.selection = null;
      broadcast(room);
    },
    SELECTION_WINDOW_MS,
  );
}

function startClueFor(room, categoryId, qIdxValue) {
  if (room.status !== 'playing') return fail('NOT_PLAYING', 'The game is not in progress.');
  if (room.active) return fail('CLUE_ACTIVE', 'Finish the current clue first.');
  if (!room.categories.some((category) => category.id === categoryId)) {
    return fail('NOT_ON_BOARD', 'That category is not on the board.');
  }
  const qIdx = Number(qIdxValue);
  if (!Number.isInteger(qIdx) || qIdx < 0 || qIdx >= QUESTIONS_PER_CATEGORY) {
    return fail('INVALID_CLUE', 'That clue does not exist.');
  }
  const usedKey = `${categoryId}:${qIdx}`;
  if (room.used.has(usedKey)) return fail('CLUE_USED', 'That clue has already been played.');

  const question = QUESTIONS[categoryId]?.[qIdx];
  if (!question) return fail('INVALID_CLUE', 'That clue does not exist.');
  if (getAvailablePlayers(room).length === 0) {
    return fail('NO_PLAYERS', 'All players are offline. Wait for someone to reconnect.');
  }

  clearAllTimers(room);
  room.selection = null;
  room.used.add(usedKey);
  room.sequence += 1;
  room.active = {
    id: `${room.code}-${room.sequence}`,
    categoryId,
    qIdx,
    value: VALUES[qIdx],
    clue: question.clue,
    answer: question.answer,
    phase: 'reading',
    readingEndsAt: now() + READING_FALLBACK_MS,
    buzzEndsAt: null,
    answerEndsAt: null,
    buzzedPlayerId: null,
    lockedOut: [],
    lastOutcome: null,
  };

  const activeId = room.active.id;
  setRoomTimer(
    room,
    'reading',
    () => {
      if (!room.active || room.active.id !== activeId || room.active.phase !== 'reading') return;
      openBuzzers(room, activeId);
      broadcast(room);
    },
    READING_FALLBACK_MS,
  );

  return success();
}

// ---------------------------------------------------------------------------
// Socket handlers
// ---------------------------------------------------------------------------

function registerHandlers(socket) {
  socket.on('time:sync', (_payload, ack) => {
    reply(ack, success({ serverNow: now() }));
  });

  // ----- Host -------------------------------------------------------------

  socket.on('host:create', (_payload, ack) => {
    cleanupRooms();
    const code = generateRoomCode();
    const room = {
      code,
      hostKey: makeKey(),
      hostSocketId: socket.id,
      hostConnected: true,
      status: 'lobby',
      players: [],
      categories: [],
      active: null,
      selection: null,
      used: new Set(),
      timers: { reading: null, buzz: null, answer: null, selection: null },
      sequence: 0,
      createdAt: now(),
      lastActivity: now(),
    };
    rooms.set(code, room);
    socket.data = { role: 'host', roomCode: code };
    socket.join(`host:${code}`);
    reply(ack, success({ roomCode: code, hostKey: room.hostKey, state: serializeState(room) }));
  });

  socket.on('host:rejoin', (payload, ack) => {
    const room = findRoom(payload?.roomCode);
    if (!room || !payload?.hostKey || room.hostKey !== payload.hostKey) {
      reply(ack, fail('ROOM_NOT_FOUND', 'That game show room is no longer available.'));
      return;
    }
    room.hostSocketId = socket.id;
    room.hostConnected = true;
    socket.data = { role: 'host', roomCode: room.code };
    socket.join(`host:${room.code}`);
    broadcast(room);
    reply(ack, success({ roomCode: room.code, hostKey: room.hostKey, state: serializeState(room) }));
  });

  socket.on('host:addCategory', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    if (room.status !== 'lobby') return reply(ack, fail('NOT_IN_LOBBY', 'Categories are locked once the game starts.'));

    const category = CATEGORY_BY_ID[payload.categoryId];
    if (!category) return reply(ack, fail('UNKNOWN_CATEGORY', 'That category does not exist.'));
    if (room.categories.some((item) => item.id === category.id)) {
      return reply(ack, fail('ALREADY_SELECTED', 'That category is already on the board.'));
    }
    if (room.categories.length >= MAX_BOARD_CATEGORIES) {
      return reply(ack, fail('BOARD_FULL', 'The board already has 6 categories. Remove one first.'));
    }
    room.categories.push({ id: category.id, addedBy: 'host' });
    broadcast(room);
    reply(ack, success());
  });

  socket.on('host:removeCategory', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    if (room.status !== 'lobby') return reply(ack, fail('NOT_IN_LOBBY', 'Categories are locked once the game starts.'));
    const index = room.categories.findIndex((item) => item.id === payload.categoryId);
    if (index === -1) return reply(ack, fail('NOT_SELECTED', 'That category is not on the board.'));
    room.categories.splice(index, 1);
    broadcast(room);
    reply(ack, success());
  });

  socket.on('host:startGame', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    if (room.status !== 'lobby') return reply(ack, fail('ALREADY_PLAYING', 'The game has already started.'));
    if (room.categories.length !== MAX_BOARD_CATEGORIES) {
      return reply(ack, fail('NEED_SIX_CATEGORIES', 'Choose exactly 6 categories for the board.'));
    }
    if (getConnectedPlayers(room).length === 0) {
      return reply(ack, fail('NEED_PLAYERS', 'Wait for at least one player to join.'));
    }
    clearAllTimers(room);
    room.players.forEach((player) => {
      player.score = 0;
    });
    room.used.clear();
    room.active = null;
    room.selection = null;
    room.status = 'playing';
    broadcast(room);
    reply(ack, success());
  });

  socket.on('host:startClue', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    if (room.status !== 'playing') return reply(ack, fail('NOT_PLAYING', 'The game is not in progress.'));
    if (room.active) return reply(ack, fail('CLUE_ACTIVE', 'Finish the current clue first.'));

    // The winner of the last clue has a short exclusive window to pick the next
    // one from their phone. When it ends (or the winner leaves), the host picks.
    if (room.selection) {
      if (now() < room.selection.endsAt) {
        const chooser = findPlayer(room, room.selection.chooserId);
        return reply(
          ack,
          fail(
            'WAIT_FOR_CHOOSER',
            `${chooser?.name || 'The last winner'} is picking the next clue. Wait for the countdown to end.`,
          ),
        );
      }
      clearTimer(room, 'selection');
      room.selection = null;
    }

    const result = startClueFor(room, payload.categoryId, payload.qIdx);
    if (!result.ok) return reply(ack, result);
    broadcast(room);
    reply(ack, success());
  });

  socket.on('host:finishReading', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    if (!room.active) return reply(ack, fail('NO_ACTIVE_CLUE', 'There is no active clue.'));
    const result = openBuzzers(room, room.active.id);
    if (result.ok) broadcast(room);
    reply(ack, result);
  });

  socket.on('host:reveal', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    const active = room.active;
    if (!active) return reply(ack, fail('NO_ACTIVE_CLUE', 'There is no active clue.'));
    if (active.phase === 'answering') {
      return reply(ack, fail('WAIT_FOR_ANSWER', 'Wait for the buzzed player to answer or for the timer to run out.'));
    }
    if (active.phase !== 'revealed') revealClue(room, active, 'nobody');
    broadcast(room);
    reply(ack, success());
  });

  socket.on('host:continue', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    if (!room.active) return reply(ack, fail('NO_ACTIVE_CLUE', 'There is no active clue.'));
    if (room.active.phase !== 'revealed') {
      return reply(ack, fail('CLUE_NOT_DONE', 'Reveal the answer before moving on.'));
    }
    const lastOutcome = room.active.lastOutcome;
    clearAllTimers(room);
    room.active = null;
    room.selection = null;
    if (room.used.size >= MAX_BOARD_CATEGORIES * QUESTIONS_PER_CATEGORY) {
      room.status = 'finished';
    } else if (lastOutcome?.type === 'correct' && lastOutcome.playerId) {
      const winner = findPlayer(room, lastOutcome.playerId);
      if (winner?.connected) beginSelection(room, winner.id);
    }
    broadcast(room);
    reply(ack, success());
  });

  socket.on('host:resetGame', (payload, ack) => {
    const { room, error } = findHostRoom(payload);
    if (error) return reply(ack, error);
    clearAllTimers(room);
    room.active = null;
    room.selection = null;
    room.used.clear();
    room.categories = [];
    room.status = 'lobby';
    room.players.forEach((player) => {
      player.score = 0;
    });
    broadcast(room);
    reply(ack, success());
  });

  // ----- Player -----------------------------------------------------------

  socket.on('player:join', (payload, ack) => {
    const code = cleanRoomCode(payload?.roomCode);
    const room = rooms.get(code);
    if (!room) return reply(ack, fail('ROOM_NOT_FOUND', 'That game room does not exist. Check the room code on the game screen.'));

    // Returning account: same player key gets the same score and profile.
    if (payload?.playerKey) {
      const existing = room.players.find((player) => player.key === payload.playerKey);
      if (!existing) return reply(ack, fail('ACCOUNT_NOT_FOUND', 'That account is not part of this room.'));
      const oldSocket = existing.socketId ? io.sockets.sockets.get(existing.socketId) : null;
      if (oldSocket && oldSocket.id !== socket.id) {
        oldSocket.leave(`play:${room.code}`);
        oldSocket.data = { ...oldSocket.data, replaced: true };
        oldSocket.emit('session:replaced');
      }
      existing.socketId = socket.id;
      existing.connected = true;
      socket.data = { role: 'player', roomCode: room.code, playerId: existing.id };
      socket.join(`play:${room.code}`);
      broadcast(room);
      return reply(
        ack,
        success({
          roomCode: room.code,
          playerId: existing.id,
          playerKey: existing.key,
          state: serializeState(room),
        }),
      );
    }

    const name = cleanName(payload?.name);
    if (name.length < 2) return reply(ack, fail('NAME_TOO_SHORT', 'Use a name with at least 2 characters.'));
    if (name.length > 16) return reply(ack, fail('NAME_TOO_LONG', 'Keep your name to 16 characters or fewer.'));
    if (room.players.some((player) => player.name.toLowerCase() === name.toLowerCase())) {
      return reply(ack, fail('NAME_TAKEN', 'That name is already taken in this room. Try another.'));
    }

    const avatar = AVATAR_BY_ID[payload?.avatar] ? payload.avatar : DEFAULT_AVATAR_ID;
    const player = {
      id: makePlayerId(),
      key: makeKey(),
      name,
      avatar,
      score: 0,
      connected: true,
      socketId: socket.id,
    };
    room.players.push(player);
    socket.data = { role: 'player', roomCode: room.code, playerId: player.id };
    socket.join(`play:${room.code}`);
    broadcast(room);
    reply(
      ack,
      success({
        roomCode: room.code,
        playerId: player.id,
        playerKey: player.key,
        state: serializeState(room),
      }),
    );
  });

  socket.on('player:addCategory', (payload, ack) => {
    const room = findRoom(socket.data?.roomCode);
    const player = room && socket.data.role === 'player' ? findPlayer(room, socket.data.playerId) : null;
    if (!room || !player) return reply(ack, fail('NOT_IN_ROOM', 'Join the game first.'));
    if (room.status !== 'lobby') return reply(ack, fail('NOT_IN_LOBBY', 'Categories are locked once the game starts.'));

    const category = CATEGORY_BY_ID[payload?.categoryId];
    if (!category) return reply(ack, fail('UNKNOWN_CATEGORY', 'That category does not exist.'));
    if (room.categories.some((item) => item.id === category.id)) {
      return reply(ack, fail('ALREADY_SELECTED', 'That category is already on the board.'));
    }
    if (room.categories.length >= MAX_BOARD_CATEGORIES) {
      return reply(ack, fail('BOARD_FULL', 'The board already has 6 categories.'));
    }
    room.categories.push({ id: category.id, addedBy: player.id });
    broadcast(room);
    reply(ack, success());
  });

  socket.on('player:removeCategory', (payload, ack) => {
    const room = findRoom(socket.data?.roomCode);
    const player = room && socket.data.role === 'player' ? findPlayer(room, socket.data.playerId) : null;
    if (!room || !player) return reply(ack, fail('NOT_IN_ROOM', 'Join the game first.'));
    if (room.status !== 'lobby') return reply(ack, fail('NOT_IN_LOBBY', 'Categories are locked once the game starts.'));
    const index = room.categories.findIndex((item) => item.id === payload?.categoryId);
    if (index === -1) return reply(ack, fail('NOT_SELECTED', 'That category is not on the board.'));
    if (room.categories[index].addedBy !== player.id) {
      return reply(ack, fail('NOT_YOURS', 'Only the player who added that category or the host can remove it.'));
    }
    room.categories.splice(index, 1);
    broadcast(room);
    reply(ack, success());
  });

  socket.on('player:selectClue', (payload, ack) => {
    const room = findRoom(socket.data?.roomCode);
    const player = room && socket.data.role === 'player' ? findPlayer(room, socket.data.playerId) : null;
    if (!room || !player) return reply(ack, fail('NOT_IN_ROOM', 'Join the game first.'));
    if (room.status !== 'playing') return reply(ack, fail('NOT_PLAYING', 'The game is not in progress.'));
    if (room.active) return reply(ack, fail('CLUE_ACTIVE', 'Finish the current clue first.'));

    const selection = room.selection;
    if (!selection) return reply(ack, fail('PICK_CLOSED', 'Time is up. The host will pick the next clue.'));
    if (selection.chooserId !== player.id) {
      const chooser = findPlayer(room, selection.chooserId);
      return reply(ack, fail('NOT_YOUR_PICK', `${chooser?.name || 'The last winner'} picks the next clue.`));
    }
    if (now() >= selection.endsAt) {
      clearTimer(room, 'selection');
      room.selection = null;
      broadcast(room);
      return reply(ack, fail('TIME_UP', 'Time is up. The host will pick the next clue.'));
    }

    const result = startClueFor(room, payload?.categoryId, payload?.qIdx);
    if (!result.ok) return reply(ack, result);
    broadcast(room);
    reply(ack, success());
  });

  socket.on('player:buzz', (_payload, ack) => {
    const room = findRoom(socket.data?.roomCode);
    const player = room && socket.data.role === 'player' ? findPlayer(room, socket.data.playerId) : null;
    if (!room || !player) return reply(ack, fail('NOT_IN_ROOM', 'Join the game first.'));
    const active = room.active;
    if (room.status !== 'playing' || !active) return reply(ack, fail('NO_CLUE', 'There is no clue open right now.'));
    if (active.phase !== 'buzzing') {
      return reply(ack, fail('BUZZ_CLOSED', 'The buzzer is not open for this clue.'));
    }
    if (now() >= active.buzzEndsAt) {
      revealClue(room, active, 'nobody');
      broadcast(room);
      return reply(ack, fail('TOO_LATE', 'Time is up for this clue.'));
    }
    if (active.lockedOut.includes(player.id)) {
      return reply(ack, fail('LOCKED_OUT', 'You are locked out of this clue.'));
    }

    clearTimer(room, 'buzz');
    active.phase = 'answering';
    active.buzzedPlayerId = player.id;
    active.buzzEndsAt = null;
    active.answerEndsAt = now() + ANSWER_WINDOW_MS;
    active.lastOutcome = null;
    scheduleAnswerTimeout(room, active.id, player.id);
    broadcast(room);
    reply(ack, success({ value: active.value }));
  });

  socket.on('player:answer', (payload, ack) => {
    const room = findRoom(socket.data?.roomCode);
    const player = room && socket.data.role === 'player' ? findPlayer(room, socket.data.playerId) : null;
    if (!room || !player) return reply(ack, fail('NOT_IN_ROOM', 'Join the game first.'));
    const active = room.active;
    if (room.status !== 'playing' || !active || active.phase !== 'answering') {
      return reply(ack, fail('NOT_YOUR_TURN', 'Nobody is answering this clue right now.'));
    }
    if (active.buzzedPlayerId !== player.id) {
      return reply(ack, fail('NOT_YOUR_TURN', 'Someone else buzzed in first.'));
    }
    if (now() >= active.answerEndsAt) {
      handleAnswerFailure(room, active, player.id, { type: 'timeout', text: null });
      broadcast(room);
      return reply(ack, fail('TIME_UP', 'Time is up!'));
    }

    const text = cleanText(payload?.text, 120);
    if (!text) return reply(ack, fail('EMPTY_ANSWER', 'Type an answer first.'));

    clearTimer(room, 'answer');
    const question = QUESTIONS[active.categoryId][active.qIdx];
    const correct = isCorrectAnswer(text, question);

    if (correct) {
      player.score += active.value;
      active.phase = 'revealed';
      active.buzzedPlayerId = null;
      active.answerEndsAt = null;
      active.lastOutcome = { type: 'correct', playerId: player.id, text, points: active.value };
    } else {
      handleAnswerFailure(room, active, player.id, { type: 'wrong', text });
    }

    broadcast(room);
    reply(ack, success({ correct, value: active.value, phase: active.phase }));
  });

  socket.on('disconnect', () => {
    const room = findRoom(socket.data?.roomCode);
    if (!room) return;

    if (socket.data.role === 'host') {
      if (room.hostSocketId === socket.id) {
        room.hostConnected = false;
        broadcast(room);
      }
      return;
    }

    if (socket.data.role === 'player') {
      const player = findPlayer(room, socket.data.playerId);
      if (player && player.socketId === socket.id) {
        player.connected = false;
        player.socketId = null;
        handlePlayerLeavingClue(room, player);
        // If the winner leaves during their pick window, the host takes over.
        if (room.selection?.chooserId === player.id) {
          clearTimer(room, 'selection');
          room.selection = null;
        }
        broadcast(room);
      }
    }
  });
}

export function createGameServer() {
  const app = express();
  const server = http.createServer(app);
  io = new Server(server, {
    cors: { origin: true, credentials: true },
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  // The phone link can come from PUBLIC_URL_FILE (preferred, so a share script
  // can update it while the server runs) or from PUBLIC_URL. A link is only
  // handed to the QR screen after this server confirms it answers /api/health.
  let publicUrlCache = { url: '', at: 0, ok: false };

  const resolveShareConfig = async () => {
    const filePath = (process.env.PUBLIC_URL_FILE || '').trim();
    const shareConfigured = Boolean(filePath || process.env.PUBLIC_URL);
    if (!shareConfigured) return { publicUrl: null, shareConfigured: false };

    let raw = '';
    if (filePath) {
      try {
        raw = fs.readFileSync(filePath, 'utf8').trim();
      } catch {
        raw = '';
      }
    }
    if (!raw) raw = (process.env.PUBLIC_URL || '').trim();
    const candidate = raw.replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(candidate)) return { publicUrl: null, shareConfigured: true };
    if (process.env.PUBLIC_URL_SKIP_CHECK === '1') return { publicUrl: candidate, shareConfigured: true };

    const checkedAt = Date.now();
    if (publicUrlCache.url === candidate && checkedAt - publicUrlCache.at < 4000) {
      return { publicUrl: publicUrlCache.ok ? candidate : null, shareConfigured: true };
    }

    let ok = false;
    try {
      const response = await fetch(`${candidate}/api/health`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(2500),
      });
      if (response.ok) {
        const body = await response.json();
        ok = body?.ok === true;
      }
    } catch {
      ok = false;
    }
    publicUrlCache = { url: candidate, at: Date.now(), ok };
    return { publicUrl: ok ? candidate : null, shareConfigured: true };
  };

  app.get('/api/config', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await resolveShareConfig());
    } catch {
      res.json({ publicUrl: null, shareConfigured: Boolean(process.env.PUBLIC_URL_FILE || process.env.PUBLIC_URL) });
    }
  });

  const distDir = path.join(ROOT, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  io.on('connection', (socket) => registerHandlers(socket));
  return { app, server, io };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { server } = createGameServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Jeopardy! Live server is running at http://0.0.0.0:${PORT}`);
    console.log(`Loaded ${CATEGORY_LIST.length} categories and ${CATEGORY_LIST.length * QUESTIONS_PER_CATEGORY} clues.`);
  });
  const shutdown = () => {
    for (const room of rooms.values()) clearAllTimers(room);
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
