import { useState } from 'react';
import { cn } from '../../lib/utils';

const SIZE_MAP = {
  xs: 'h-5 w-5 text-[9px]',
  sm: 'h-7 w-7 text-[10px]',
  md: 'h-10 w-10 text-xs',
  lg: 'h-14 w-14 text-sm',
};

export const TeamCrest = ({ team, size = 'md', className }) => {
  const [failedUrl, setFailedUrl] = useState(null);
  const crestUrl = team?.crest_url;
  const label = team?.tla || team?.short_name?.slice(0, 3)?.toUpperCase() || 'FC';

  if (!crestUrl || failedUrl === crestUrl) {
    return (
      <span
        aria-hidden="true"
        data-fallback
        className={cn(
          'team-crest inline-flex shrink-0 items-center justify-center font-mono font-semibold',
          SIZE_MAP[size] || SIZE_MAP.md,
          className
        )}
      >
        {label}
      </span>
    );
  }

  return (
    <span
      className={cn(
        'team-crest inline-flex shrink-0 items-center justify-center p-0.5',
        SIZE_MAP[size] || SIZE_MAP.md,
        className
      )}
    >
      <img
        src={crestUrl}
        alt=""
        loading="lazy"
        onError={() => setFailedUrl(crestUrl)}
        className="h-full w-full object-contain"
      />
    </span>
  );
};
