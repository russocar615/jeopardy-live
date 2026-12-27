export default function Brand({ compact = false }) {
  return (
    <div className={`brand ${compact ? 'brand-compact' : ''}`} aria-label="Jeopardy Live">
      <div className="brand-kicker">GAME SHOW NIGHT</div>
      <div className="brand-title">
        <span>JEOPARDY</span>
        <b>!</b>
        <em>LIVE</em>
      </div>
    </div>
  );
}
