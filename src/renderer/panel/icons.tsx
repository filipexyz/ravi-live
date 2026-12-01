import type { ComponentChildren } from "preact";

/** The panel's own small drawings: lines in the current colour, nothing borrowed. */

interface IconProps {
  size?: number;
}

function Icon({ size = 14, box = 14, children }: IconProps & { box?: number; children: ComponentChildren }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${box} ${box}`}
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const MicIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="5" y="1.2" width="4" height="7" rx="2" />
    <path d="M2.8 6.6a4.2 4.2 0 0 0 8.4 0M7 10.8v2" />
  </Icon>
);

export const MicOffIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="5" y="1.2" width="4" height="7" rx="2" />
    <path d="M2.8 6.6a4.2 4.2 0 0 0 8.4 0M7 10.8v2M1.6 1.6l10.8 10.8" />
  </Icon>
);

/** A loudspeaker with a cross: Ravi's voice silenced here. */
export const HushIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M1.5 5.2h2.2l3-2.6v8.8l-3-2.6H1.5zM9.3 5.2l3.2 3.6M12.5 5.2 9.3 8.8" />
  </Icon>
);

/** A handset laid down. */
export const HangUpIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M1.4 9.2V8.3c0-.8.5-1.5 1.2-1.8a11 11 0 0 1 8.8 0c.7.3 1.2 1 1.2 1.8v.9c0 .4-.3.7-.7.7H9.8a.7.7 0 0 1-.7-.7V8.1a8 8 0 0 0-4.2 0v1.1c0 .4-.3.7-.7.7H2.1a.7.7 0 0 1-.7-.7z" />
  </Icon>
);

export const ChevronIcon = ({ size = 10, up = false }: IconProps & { up?: boolean }) => (
  <Icon size={size} box={10}>
    <path d={up ? "M2 6.5l3-3 3 3" : "M2 3.5l3 3 3-3"} />
  </Icon>
);

export const GearIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="7" cy="7" r="1.4" />
    <circle cx="7" cy="7" r="3.9" />
    {/* Six square teeth: thin rays would read as a sun. */}
    <path
      stroke-width="2.4"
      stroke-linecap="butt"
      d="M7 3.2V1.3M10.3 5.1L11.9 4.2M10.3 8.9L11.9 9.8M7 10.8V12.7M3.7 8.9L2.1 9.8M3.7 5.1L2.1 4.2"
    />
  </Icon>
);

export const CloseIcon = ({ size = 12 }: IconProps) => (
  <Icon size={size} box={12}>
    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
  </Icon>
);

export const CopyIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4.5" y="4.5" width="7.5" height="7.5" rx="1.5" />
    <path d="M9.5 2.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1" />
  </Icon>
);

/** The marks of the work lane, 11 px. */
function Mark({ children }: { children: ComponentChildren }) {
  return (
    <svg class="mk" width="11" height="11" viewBox="0 0 11 11" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

const STROKE = { fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" } as const;

/** It ended well. */
export const CheckMark = () => (
  <Mark>
    <path d="M1.8 5.9l2.5 2.4 4.9-5.6" {...STROKE} stroke-linejoin="round" />
  </Mark>
);

/** It is running. */
export const PlayMark = () => (
  <Mark>
    <path d="M2.5 1.6v7.8l6.6-3.9z" fill="currentColor" />
  </Mark>
);

/** It failed. */
export const CrossMark = () => (
  <Mark>
    <path d="M2.2 2.2l6.6 6.6M8.8 2.2l-6.6 6.6" {...STROKE} />
  </Mark>
);

/** It has not started. */
export const DotMark = () => (
  <Mark>
    <circle cx="5.5" cy="5.5" r="1.4" fill="currentColor" />
  </Mark>
);

/** It was called off, or nobody answered. */
export const RingMark = () => (
  <Mark>
    <circle cx="5.5" cy="5.5" r="3.2" fill="none" stroke="currentColor" stroke-width="1.4" />
  </Mark>
);
