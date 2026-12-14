import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CalendarDays, GitBranch, Trophy } from 'lucide-react';
import { AnimatedTabs } from './ui/AnimatedTabs';
import { TactiqLogo } from './ui/TactiqLogo';

const NAV_TABS = [
  { id: '/', label: 'Fixtures', icon: CalendarDays },
  { id: '/standings', label: 'Standings', icon: Trophy },
];

export const Navbar = () => {
  const location = useLocation();
  const navigate = useNavigate();

  const onStatusPage = location.pathname.startsWith('/status');
  const activeRoute = location.pathname.startsWith('/standings')
    ? '/standings'
    : onStatusPage
      ? ''
      : '/';

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#08090c]/88 backdrop-blur-xl">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-5 sm:gap-7">
          <Link to="/" className="group flex items-center gap-2.5 shrink-0">
            <TactiqLogo className="h-8 w-8 transition-transform duration-200 group-hover:scale-105" />
            <div className="flex items-center gap-2">
              <span className="font-display text-lg font-bold tracking-tight text-white">
                Tactiq
              </span>
              <span className="hidden rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-400 sm:inline-block">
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
              size="md"
            />
          </nav>
        </div>

        <Link
          to="/status"
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
            onStatusPage
              ? 'border-amber-300/40 bg-amber-300/12 text-amber-200'
              : 'border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
          }`}
          title="Ingestion Pipelines & Data Freshness"
        >
          <GitBranch className="h-3 w-3 text-amber-300/80" />
          <span className="hidden sm:inline">Ingestion Pipelines</span>
          <span className="sm:hidden">Pipelines</span>
        </Link>
      </div>
    </header>
  );
};
