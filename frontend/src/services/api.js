const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api/v1';

export const fetchFixtures = async ({ view = 'upcoming', matchday = null, search = '' } = {}) => {
  const params = new URLSearchParams({ view });
  if (matchday) params.set('matchday', String(matchday));
  if (search.trim()) params.set('search', search.trim());

  const response = await fetch(`${API_BASE_URL}/fixtures?${params.toString()}`);
  if (!response.ok) throw new Error('Failed to load Premier League fixtures');
  return await response.json();
};

export const fetchMatchDetail = async (matchId) => {
  const response = await fetch(`${API_BASE_URL}/matches/${matchId}`);
  if (!response.ok) {
    if (response.status === 404) throw new Error('Match not found');
    throw new Error('Failed to load match details');
  }
  return await response.json();
};

export const analyzeMatch = async (matchId, force = false) => {
  const response = await fetch(
    `${API_BASE_URL}/matches/${matchId}/analyze?force=${force ? 'true' : 'false'}`,
    { method: 'POST' }
  );
  if (!response.ok) {
    let detail = 'Analysis generation failed. Please retry.';
    try {
      const errJson = await response.json();
      if (errJson?.detail) detail = errJson.detail;
    } catch {
      // ignore json parse error
    }
    throw new Error(detail);
  }
  return await response.json();
};

export const analyzePostMatch = async (matchId, force = false) => {
  const response = await fetch(
    `${API_BASE_URL}/matches/${matchId}/post-match-analyze?force=${force ? 'true' : 'false'}`,
    { method: 'POST' }
  );
  if (!response.ok) {
    let detail = 'Post-match review failed. Please retry.';
    try {
      const errJson = await response.json();
      if (errJson?.detail) detail = errJson.detail;
    } catch {
      // ignore json parse error
    }
    throw new Error(detail);
  }
  return await response.json();
};

export const fetchStandings = async () => {
  const response = await fetch(`${API_BASE_URL}/standings`);
  if (!response.ok) throw new Error('Failed to load league standings');
  return await response.json();
};

export const fetchIngestionStatus = async () => {
  const response = await fetch(`${API_BASE_URL}/ingestion/status`);
  if (!response.ok) throw new Error('Failed to load pipeline status');
  return await response.json();
};
