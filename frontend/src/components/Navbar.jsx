import { Link, NavLink, useLocation } from 'react-router-dom';
import { Activity, CalendarDays, ListOrdered } from 'lucide-react';
import { TactiqLogo } from './ui/TactiqLogo';

export const Navbar = () => {
  const { pathname } = useLocation();
  const onMatchPage = pathname.startsWith('/matches/');

  return (
    <header className="site-header">
      <div className="page-shell site-header-inner">
        <Link to="/" className="brand" aria-label="Tactiq home">
          <TactiqLogo className="size-9 shrink-0" />
          <span>tactiq<span className="brand-period">.</span></span>
        </Link>

        <nav className="site-nav" aria-label="Main navigation">
          <NavLink to="/" end className={`nav-link${onMatchPage ? ' nav-link-context' : ''}`}>
            <CalendarDays aria-hidden="true" /> Fixtures
          </NavLink>
          <NavLink to="/standings" className="nav-link">
            <ListOrdered aria-hidden="true" /> Standings
          </NavLink>
        </nav>

        <NavLink to="/status" className="nav-status" aria-label="Ingestion pipelines and data status">
          <Activity aria-hidden="true" />
          <span>Data status</span>
        </NavLink>
      </div>
    </header>
  );
};
