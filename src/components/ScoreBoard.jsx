import Avatar from './Avatar.jsx';

export function sortedPlayers(players) {
  return [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export default function ScoreBoard({ players, meId = null, big = false }) {
  const sorted = sortedPlayers(players);
  return (
    <ol className={`scoreboard ${big ? 'scoreboard-big' : ''}`}>
      {sorted.map((player, index) => (
        <li key={player.id} className={`${player.id === meId ? 'is-me' : ''} ${!player.connected ? 'is-offline' : ''}`}>
          <span className="score-rank">{index + 1}</span>
          <Avatar avatarId={player.avatar} size={big ? 'md' : 'sm'} />
          <span className="score-name">
            {player.name}
            {player.id === meId && <em className="you-tag">YOU</em>}
            {!player.connected && <em className="offline-tag">offline</em>}
          </span>
          <span className="score-value">${player.score.toLocaleString('en-US')}</span>
        </li>
      ))}
    </ol>
  );
}
