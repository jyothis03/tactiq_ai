import { cn } from '../../lib/utils';

export const AnimatedTabs = ({
  tabs,
  activeTab,
  onChange,
  className,
  ariaLabel,
  size = 'md',
}) => {
  return (
    <div className={cn('segmented-control', className)} role="group" aria-label={ariaLabel}>
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        const Icon = tab.icon;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            aria-pressed={isActive}
            className={cn(
              'segmented-button relative inline-flex items-center gap-2 rounded-md font-semibold transition-colors whitespace-nowrap',
              size === 'sm' ? 'px-2.5 py-1.5 text-xs sm:px-3' : 'px-4 py-2 text-sm'
            )}
          >
            <span className="relative z-10 flex items-center gap-1.5">
              {Icon && <Icon aria-hidden="true" className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />}
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[10px] font-mono font-semibold',
                    isActive
                      ? 'bg-zinc-950/15 text-zinc-900'
                      : 'bg-white/10 text-zinc-300'
                  )}
                >
                  {tab.badge}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
};
