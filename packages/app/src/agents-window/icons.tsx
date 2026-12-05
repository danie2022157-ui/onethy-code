import type { JSX } from "solid-js"

type SvgProps = {
  class?: string
  size?: number
}

function Svg(props: SvgProps & { children: JSX.Element; viewBox?: string }) {
  const size = () => props.size ?? 15

  return (
    <svg
      width={size()}
      height={size()}
      viewBox={props.viewBox ?? "0 0 16 16"}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      class={props.class}
      aria-hidden="true"
    >
      {props.children}
    </svg>
  )
}

export function OverviewHomeIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M2.5 7.4 8 2.6l5.5 4.8V13a1 1 0 0 1-1 1H9.8V9.8H6.2V14H3.5a1 1 0 0 1-1-1V7.4Z"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      />
    </Svg>
  )
}

export function PluginPuzzleIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M6.2 2.4a1.5 1.5 0 0 1 3 0v.9h2.2a1.1 1.1 0 0 1 1.1 1.1v2.2h.9a1.5 1.5 0 0 1 0 3h-.9v2.2a1.1 1.1 0 0 1-1.1 1.1H9.2v-.9a1.5 1.5 0 0 0-3 0v.9H4a1.1 1.1 0 0 1-1.1-1.1V9.6h.9a1.5 1.5 0 0 0 0-3h-.9V4.4A1.1 1.1 0 0 1 4 3.3h2.2v-.9Z"
        stroke="currentColor"
        stroke-width="1.25"
        stroke-linejoin="round"
      />
    </Svg>
  )
}

export function InstructionsBookIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M2.5 3.4A1.4 1.4 0 0 1 3.9 2h3.3A1.8 1.8 0 0 1 8 2.6 1.8 1.8 0 0 1 8.8 2h3.3a1.4 1.4 0 0 1 1.4 1.4v9.2a1 1 0 0 1-1 1H9.2a1.6 1.6 0 0 0-1.2.6 1.6 1.6 0 0 0-1.2-.6H3.5a1 1 0 0 1-1-1V3.4Z"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      />
      <path d="M8 2.8v10.8" stroke="currentColor" stroke-width="1.2" opacity="0.7" />
    </Svg>
  )
}

export function CanvasBoardIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" stroke="currentColor" stroke-width="1.3" />
      <rect x="4.3" y="4.8" width="3.2" height="2.6" rx="0.6" stroke="currentColor" stroke-width="1.15" />
      <rect x="8.8" y="8.4" width="3" height="2.8" rx="0.6" stroke="currentColor" stroke-width="1.15" />
      <path d="M7.5 6.1h1.3v2.3" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" />
    </Svg>
  )
}

export function HookBoltIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M9.1 1.8 3.8 8.7h4.1L6.9 14.2l5.3-6.9H8.1l1-5.5Z"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      />
    </Svg>
  )
}

export function ToolsWrenchIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M10.4 2.4a3.2 3.2 0 0 0-3.7 4.4L3 10.5a1.5 1.5 0 0 0 2.1 2.1l3.7-3.7a3.2 3.2 0 0 0 4.4-3.7l-1.9 1.9-1.8-1.8 1.9-1.9Z"
        stroke="currentColor"
        stroke-width="1.28"
        stroke-linejoin="round"
      />
    </Svg>
  )
}

export function AutomationsClockIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.3" />
      <path d="M8 4.8V8l2.3 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </Svg>
  )
}

export function DiffChangesIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <rect x="2.5" y="2" width="11" height="12" rx="1.6" stroke="currentColor" stroke-width="1.3" />
      <path d="M5.5 6h5M8 3.8v4.4M5.5 11.2h5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </Svg>
  )
}

export function FilesDocIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M4.2 2.2h5.2l3.4 3.4v8.2a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linejoin="round"
      />
      <path d="M9.4 2.2v3.4h3.4" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
    </Svg>
  )
}

export function BrowserGlobeIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.3" />
      <ellipse cx="8" cy="8" rx="2.5" ry="5.6" stroke="currentColor" stroke-width="1.2" />
      <path d="M2.6 8h10.8" stroke="currentColor" stroke-width="1.2" />
    </Svg>
  )
}

export function PanelRightIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" stroke="currentColor" stroke-width="1.3" />
      <path d="M10 2.5v11" stroke="currentColor" stroke-width="1.3" />
    </Svg>
  )
}

export function ArrowLeftIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="M12.5 8h-9M7.2 4.2 3.5 8l3.7 3.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
    </Svg>
  )
}

export function ArrowRightIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="M3.5 8h9M8.8 4.2 12.5 8l-3.7 3.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
    </Svg>
  )
}

export function PlusSmallIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </Svg>
  )
}

export function FilterFunnelIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 3.2h11l-4.2 4.8v4.2l-2.6 1.3V8L2.5 3.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
    </Svg>
  )
}

export function ArchiveBoxIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <rect x="2.2" y="2.8" width="11.6" height="2.8" rx="0.8" stroke="currentColor" stroke-width="1.25" />
      <path d="M3.2 5.6v7a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1v-7M6.3 8.8h3.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </Svg>
  )
}

export function MoreDotsIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <circle cx="3.8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="12.2" cy="8" r="1.15" fill="currentColor" />
    </Svg>
  )
}

export function ExternalOpenIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M7.2 3.2H3.8a1.3 1.3 0 0 0-1.3 1.3v7.7a1.3 1.3 0 0 0 1.3 1.3h7.7a1.3 1.3 0 0 0 1.3-1.3V8.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </Svg>
  )
}

export function LaptopDeviceIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="3.2" width="10" height="7" rx="1.1" stroke="currentColor" stroke-width="1.25" />
      <path d="M1.8 12.2h12.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </Svg>
  )
}

export function CheckMarkIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="m3.5 8.2 3 3 6-6.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </Svg>
  )
}

export function CloseXIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
    </Svg>
  )
}

export function MaximizeExpandIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path d="M9.8 2.8h3.4v3.4M6.2 13.2H2.8V9.8M13.2 2.8 9.2 6.8M2.8 13.2l4-4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </Svg>
  )
}

export function ChevronIcon(props: SvgProps & { direction?: "up" | "down" | "right" | "left" }) {
  const rotation = () => {
    if (props.direction === "up") return "rotate(180deg)"
    if (props.direction === "right") return "rotate(-90deg)"
    if (props.direction === "left") return "rotate(90deg)"

    return "none"
  }

  return (
    <Svg {...props}>
      <path
        d="m4.5 6.2 3.5 3.6 3.5-3.6"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
        style={{ transform: rotation(), "transform-origin": "center" }}
      />
    </Svg>
  )
}

export function AutopilotSparkIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <path
        d="M8 2.2 9.5 6l3.8 1.5-3.8 1.5L8 12.8 6.5 9 2.7 7.5 6.5 6 8 2.2Z"
        stroke="currentColor"
        stroke-width="1.25"
        stroke-linejoin="round"
      />
      <circle cx="12.6" cy="3.4" r="1" fill="currentColor" />
    </Svg>
  )
}

export function UserProfileIcon(props: SvgProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="5.6" r="2.4" stroke="currentColor" stroke-width="1.3" />
      <path d="M3.2 13.4a4.8 4.8 0 0 1 9.6 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </Svg>
  )
}
