import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { FixturesPage } from './pages/FixturesPage';
import { MatchDetailPage } from './pages/MatchDetailPage';
import { StandingsPage } from './pages/StandingsPage';
import { IngestionStatusPage } from './pages/IngestionStatusPage';
import './tactiq.css';

function App() {
  return (
    <Router>
      <div className="min-h-screen flex flex-col">
        <a href="#main-content" className="skip-link">Skip to content</a>
        <Navbar />
        <main id="main-content" className="min-w-0 flex-1" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<FixturesPage />} />
            <Route path="/matches/:matchId" element={<MatchDetailPage />} />
            <Route path="/standings" element={<StandingsPage />} />
            <Route path="/status" element={<IngestionStatusPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <footer className="site-footer">
          <div className="page-shell site-footer-inner">
            <span>Tactiq <span aria-hidden="true">/</span> Premier League 2026/27</span>
            <a href="https://www.football-data.org/">Football data provided by the Football-Data.org API</a>
          </div>
        </footer>
      </div>
    </Router>
  );
}

export default App;
