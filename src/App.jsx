import Host from './Host.jsx';
import Player from './Player.jsx';

export default function App() {
  const path = window.location.pathname.replace(/\/+$/, '').toLowerCase();
  const isPlayer = path === '/play' || path.startsWith('/play/');
  return isPlayer ? <Player /> : <Host />;
}
