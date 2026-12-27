// Built-in profile pictures. No uploads or external image hosts are needed.
export const AVATARS = [
  { id: 'fox', emoji: '🦊', label: 'Fox', from: '#fb923c', to: '#c2410c' },
  { id: 'panda', emoji: '🐼', label: 'Panda', from: '#64748b', to: '#1e293b' },
  { id: 'frog', emoji: '🐸', label: 'Frog', from: '#a3e635', to: '#3f6212' },
  { id: 'lion', emoji: '🦁', label: 'Lion', from: '#facc15', to: '#b45309' },
  { id: 'octopus', emoji: '🐙', label: 'Octopus', from: '#f472b6', to: '#9d174d' },
  { id: 'unicorn', emoji: '🦄', label: 'Unicorn', from: '#c084fc', to: '#6d28d9' },
  { id: 'tiger', emoji: '🐯', label: 'Tiger', from: '#fb923c', to: '#9a3412' },
  { id: 'koala', emoji: '🐨', label: 'Koala', from: '#94a3b8', to: '#475569' },
  { id: 'monkey', emoji: '🐵', label: 'Monkey', from: '#d6a06a', to: '#78350f' },
  { id: 'wolf', emoji: '🐺', label: 'Wolf', from: '#7dd3fc', to: '#0369a1' },
  { id: 'owl', emoji: '🦉', label: 'Owl', from: '#fbbf24', to: '#92400e' },
  { id: 'bee', emoji: '🐝', label: 'Bee', from: '#fde047', to: '#a16207' },
  { id: 'dolphin', emoji: '🐬', label: 'Dolphin', from: '#38bdf8', to: '#1d4ed8' },
  { id: 'dino', emoji: '🦖', label: 'Dino', from: '#4ade80', to: '#166534' },
  { id: 'cat', emoji: '🐱', label: 'Cat', from: '#fdba74', to: '#c2410c' },
  { id: 'dog', emoji: '🐶', label: 'Dog', from: '#fcd34d', to: '#b45309' },
];

export const AVATAR_BY_ID = Object.fromEntries(AVATARS.map((a) => [a.id, a]));
export const DEFAULT_AVATAR_ID = 'fox';
