const baseProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
};

export const MicIcon = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
    <line x1="12" y1="18" x2="12" y2="21" />
  </svg>
);

export const MicOffIcon = (props) => (
  <svg {...baseProps} {...props}>
    <line x1="2" y1="2" x2="22" y2="22" />
    <path d="M9 9v2a3 3 0 0 0 5.12 2.12" />
    <path d="M15 9.34V6a3 3 0 0 0-5.94-.6" />
    <path d="M17 16.95A7 7 0 0 1 5 11v-1" />
    <path d="M19 10v1a7 7 0 0 1-.11 1.23" />
    <line x1="12" y1="18" x2="12" y2="21" />
  </svg>
);

export const VideoIcon = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="2" y="6" width="14" height="12" rx="2.5" />
    <path d="m16 10 6-3.5v11L16 14z" />
  </svg>
);

export const VideoOffIcon = (props) => (
  <svg {...baseProps} {...props}>
    <line x1="2" y1="2" x2="22" y2="22" />
    <path d="M10.66 6H14a2 2 0 0 1 2 2v2.34l6-3.84v11L18.5 15.2" />
    <path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1.5" />
  </svg>
);

export const SwitchCamIcon = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M11 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3l2-2h6l2 2h3a2 2 0 0 1 2 2v4" />
    <path d="M18 14v3h-3" />
    <path d="M15 21a4 4 0 0 0 6-3.5" />
    <path d="M18 17a4 4 0 0 0-3.5 1" />
  </svg>
);

export const NextIcon = (props) => (
  <svg {...baseProps} {...props}>
    <polygon points="5 5 15 12 5 19 5 5" fill="currentColor" stroke="none" />
    <line x1="19" y1="5" x2="19" y2="19" />
  </svg>
);

export const PlayIcon = (props) => (
  <svg {...baseProps} {...props}>
    <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
  </svg>
);

export const StopIcon = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none" />
  </svg>
);

export const ChatIcon = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M21 14a3 3 0 0 1-3 3H8l-5 4V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3z" />
  </svg>
);

export const SendIcon = (props) => (
  <svg {...baseProps} {...props}>
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  </svg>
);

export const LayoutSplitIcon = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <line x1="12" y1="4" x2="12" y2="20" />
  </svg>
);

export const LayoutStageIcon = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <rect x="13" y="12.5" width="5.5" height="4.5" rx="1" fill="currentColor" stroke="none" />
  </svg>
);

export const SlidersIcon = (props) => (
  <svg {...baseProps} {...props}>
    <line x1="4" y1="7" x2="20" y2="7" />
    <circle cx="9" cy="7" r="2" fill="currentColor" stroke="none" />
    <line x1="4" y1="12" x2="20" y2="12" />
    <circle cx="15" cy="12" r="2" fill="currentColor" stroke="none" />
    <line x1="4" y1="17" x2="20" y2="17" />
    <circle cx="11" cy="17" r="2" fill="currentColor" stroke="none" />
  </svg>
);

export const CopyIcon = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

export const LinkIcon = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93" />
    <path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13 19.07" />
  </svg>
);

export const CheckIcon = (props) => (
  <svg {...baseProps} {...props}>
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

export const SwapIcon = (props) => (
  <svg {...baseProps} {...props}>
    <path d="m7 16-4-4 4-4" />
    <path d="M3 12h18" />
    <path d="m17 8 4 4-4 4" />
  </svg>
);

export const CloseIcon = (props) => (
  <svg {...baseProps} {...props}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

export const RefreshIcon = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <polyline points="3 3 3 8 8 8" />
  </svg>
);
