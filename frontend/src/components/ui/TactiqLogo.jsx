export const TactiqLogo = ({ className = 'h-8 w-8' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 64 64"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <rect width="64" height="64" rx="16" fill="#0F1219" />
    <rect x="1.5" y="1.5" width="61" height="61" rx="14.5" stroke="#E2B857" strokeOpacity="0.34" strokeWidth="2" />
    <path
      d="M16 17.5C16 15.8431 17.3431 14.5 19 14.5H45C46.6569 14.5 48 15.8431 48 17.5V34.2C48 41.9 39.8 47.4 32 50.5C24.2 47.4 16 41.9 16 34.2V17.5Z"
      fill="#151923"
      stroke="#F4F4F5"
      strokeOpacity="0.9"
      strokeWidth="2.4"
    />
    <path d="M22 23.5H42" stroke="#E2B857" strokeWidth="2.8" strokeLinecap="round" />
    <path d="M32 23.5V43" stroke="#E2B857" strokeWidth="2.8" strokeLinecap="round" />
    <circle cx="32" cy="33" r="4.5" fill="#0F1219" stroke="#F4F4F5" strokeWidth="2" />
    <circle cx="32" cy="33" r="1.6" fill="#E2B857" />
  </svg>
);
