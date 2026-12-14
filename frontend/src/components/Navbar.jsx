import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Trophy, CalendarDays, TableProperties, Activity } from 'lucide-react';
import { AnimatedTabs } from './ui/AnimatedTabs';

const NAV_TABS = [
  { id: '/', label: 'Fixtures', icon: CalendarDays },
  { id: '/standings', label: 'Standings', icon: TableProperties },
  { id: '/status', label: 'Pipeline Status', icon: Activity },
];

export const Navbar = () => {
  const location = useLocation();
  const navigate = useNavigate();

  const activeRoute =
    location.pathname.startsWith('/standings')
      ? '/standings'
      : location.pathname.startsWith('/status')
        ? '/status'
        : '/';

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#09090b]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link to="/" className="group flex items-center gap-3">
          <div className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-amber-300/25 bg-amber-300/10 transition-transform duration-300 group-hover:scale-105">
            <Trophy className="h-4.5 w-4.5 text-amber-300" />
          </div>
          <div className="flex items-center gap-2">
            <span className="font-display text-xl font-bold tracking-tight text-white">
              Tactiq<span className="text-amber-300">AI</span>
            </span>
            <span className="hidden rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-400 sm:inline-block">
              PL 26/27
            </span>
          </div>
        </Link>

        <nav className="no-scrollbar overflow-x-auto">
          <AnimatedTabs
            tabs={NAV_TABS}
            activeTab={activeRoute}
            onChange={(route) => navigate(route)}
            layoutId="navbar-route-pill"
            size="sm"
          />
        </nav>

        <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-zinc-900/90 px-3 py-1.5 lg:flex">
          <span className="h-2 w-2 rounded-full bg-amber-300" />
          <span className="font-mono text-[11px] font-medium text-zinc-300">
            Neon Postgres • Tool Agent
          </span>
        </div>
      </div>
    </header>
  );
};
