// Shared between the server and the browser. Only names and icons live here.
// The clues and answers stay on the server until they are revealed.
export const CATEGORY_LIST = [
  { id: 'world-capitals', name: 'World Capitals', icon: '🌍' },
  { id: 'us-presidents', name: 'U.S. Presidents', icon: '🎩' },
  { id: 'science-lab', name: 'Science Lab', icon: '🔬' },
  { id: 'space', name: 'Space & Astronomy', icon: '🔭' },
  { id: 'movie-classics', name: 'Movie Classics', icon: '🎬' },
  { id: 'music-hits', name: 'Music Hits', icon: '🎵' },
  { id: 'ancient-history', name: 'Ancient History', icon: '🏛️' },
  { id: 'world-geography', name: 'World Geography', icon: '🗺️' },
  { id: 'literature', name: 'Literature', icon: '📚' },
  { id: 'art', name: 'Art & Artists', icon: '🎨' },
  { id: 'animals', name: 'Animals', icon: '🦁' },
  { id: 'food', name: 'Food & Cooking', icon: '🍳' },
  { id: 'sports', name: 'Sports Legends', icon: '🏆' },
  { id: 'technology', name: 'Technology', icon: '💻' },
  { id: 'mythology', name: 'Mythology', icon: '⚡' },
  { id: 'human-body', name: 'Human Body', icon: '🫀' },
  { id: 'math', name: 'Math & Numbers', icon: '🔢' },
  { id: 'pop-culture', name: 'Pop Culture', icon: '🌟' },
  { id: 'broadway', name: 'Broadway & Musicals', icon: '🎭' },
  { id: 'ocean', name: 'Ocean Life', icon: '🌊' },
  { id: 'weather', name: 'Weather & Climate', icon: '⛅' },
  { id: 'inventions', name: 'Inventions', icon: '💡' },
  { id: 'words', name: 'Languages & Words', icon: '🔤' },
  { id: 'video-games', name: 'Video Games', icon: '🎮' },
  { id: 'animation', name: 'Cartoons & Animation', icon: '📺' },
  { id: 'transport', name: 'Cars & Transport', icon: '🚗' },
  { id: 'landmarks', name: 'Famous Landmarks', icon: '🗼' },
  { id: 'chemistry', name: 'Chemistry', icon: '⚗️' },
  { id: 'sitcoms', name: 'TV Sitcoms', icon: '🛋️' },
  { id: 'board-games', name: 'Chess & Board Games', icon: '🎲' },
  { id: 'pop-girl-songs', name: 'Pop Girl Songs', icon: '💖' },
  { id: 'sweatshirt-brands', name: "Girls' Sweatshirt Brands", icon: '🧥' },
  { id: 'social-apps', name: 'Famous Social Apps', icon: '📱' },
  { id: 'black-rappers', name: 'Black Rappers', icon: '🎙️' },
];

export const CATEGORY_BY_ID = Object.fromEntries(CATEGORY_LIST.map((c) => [c.id, c]));

export const MAX_BOARD_CATEGORIES = 6;
export const QUESTIONS_PER_CATEGORY = 5;
export const VALUES = [100, 200, 300, 400, 500];
