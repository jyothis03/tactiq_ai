import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { FixturesPage } from './pages/FixturesPage';
import { MatchDetailPage } from './pages/MatchDetailPage';
import { StandingsPage } from './pages/StandingsPage';
import { IngestionStatusPage } from './pages/IngestionStatusPage';
import './index.css';

function App() {
  return (
    <Router>
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-1">
          <Routes>
            <Route path="/" element={<FixturesPage />} />
            <Route path="/matches/:matchId" element={<MatchDetailPage />} />
            <Route path="/standings" element={<StandingsPage />} />
            <Route path="/status" element={<IngestionStatusPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <footer className="border-t border-white/[0.06] bg-[#08090c] py-5 text-xs text-zinc-500">
          <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 sm:flex-row sm:px-6">
            <span>Tactiq • 2026/27 Premier League</span>
            <span>Match &amp; standings data provided by Football-Data.org</span>
          </div>
        </footer>
      </div>
    </Router>
  );
}

export default App;
