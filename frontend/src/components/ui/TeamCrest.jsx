import { useState } from 'react';
import { cn } from '../../lib/utils';

const SIZE_MAP = {
  xs: 'h-5 w-5 text-[9px]',
  sm: 'h-7 w-7 text-[10px]',
  md: 'h-10 w-10 text-xs',
  lg: 'h-14 w-14 text-sm',
};

/**
 * Club crest image with clean dark backing and TLA fallback badge.
 */
export const TeamCrest = ({ team, size = 'md', className }) => {
  const [failed, setFailed] = useState(false);
  const crestUrl = team?.crest_url;
  const label = team?.tla || team?.short_name?.slice(0, 3)?.toUpperCase() || 'FC';

  if (!crestUrl || failed) {
    return (
      <div
        className={cn(
          'flex shrink-0 items-center justify-center rounded-xl border border-white/15 bg-zinc-800/80 font-mono font-bold text-amber-200',
          SIZE_MAP[size] || SIZE_MAP.md,
          className
        )}
      >
        {label}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] p-1',
        SIZE_MAP[size] || SIZE_MAP.md,
        className
      )}
    >
      <img
        src={crestUrl}
        alt={team?.name || label}
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-full w-full object-contain"
      />
    </div>
  );
};
