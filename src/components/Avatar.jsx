import { AVATAR_BY_ID, AVATARS } from '../../shared/avatars.js';

export function avatarFor(avatarId) {
  return AVATAR_BY_ID[avatarId] ?? AVATARS[0];
}

export default function Avatar({ avatarId, size = 'md', className = '' }) {
  const avatar = avatarFor(avatarId);
  return (
    <span
      className={`avatar avatar-${size} ${className}`}
      style={{ background: `linear-gradient(145deg, ${avatar.from}, ${avatar.to})` }}
      role="img"
      aria-label={`${avatar.label} profile picture`}
      title={avatar.label}
    >
      <span aria-hidden="true">{avatar.emoji}</span>
    </span>
  );
}
