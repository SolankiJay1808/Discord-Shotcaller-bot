import type { BotConnectionState } from '../types';

export function DemoBadge({ label = 'DEMO DATA' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-[#F5A623]/40 bg-[#F5A623]/10 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-[#F5A623] uppercase">
      <span className="h-1.5 w-1.5 rounded-full bg-[#F5A623]" />
      {label}
    </span>
  );
}

const STATE_STYLES: Record<
  BotConnectionState,
  { label: string; dot: string; text: string; bg: string; border: string }
> = {
  offline: {
    label: 'Offline',
    dot: 'bg-slate-400',
    text: 'text-slate-300',
    bg: 'bg-slate-500/10',
    border: 'border-slate-500/30',
  },
  connecting: {
    label: 'Connecting',
    dot: 'bg-[#F5A623]',
    text: 'text-[#F5A623]',
    bg: 'bg-[#F5A623]/10',
    border: 'border-[#F5A623]/30',
  },
  online: {
    label: 'Gateway Online',
    dot: 'bg-[#398BE8]',
    text: 'text-[#398BE8]',
    bg: 'bg-[#398BE8]/10',
    border: 'border-[#398BE8]/30',
  },
  voice_ready: {
    label: 'Voice Ready',
    dot: 'bg-[#20C997]',
    text: 'text-[#20C997]',
    bg: 'bg-[#20C997]/10',
    border: 'border-[#20C997]/30',
  },
  reconnecting: {
    label: 'Reconnecting',
    dot: 'bg-[#F5A623]',
    text: 'text-[#F5A623]',
    bg: 'bg-[#F5A623]/10',
    border: 'border-[#F5A623]/30',
  },
  error: {
    label: 'Error',
    dot: 'bg-[#EF5350]',
    text: 'text-[#EF5350]',
    bg: 'bg-[#EF5350]/10',
    border: 'border-[#EF5350]/30',
  },
};

export function ConnectionStatePill({
  state,
  isDemo,
}: {
  state: BotConnectionState;
  isDemo?: boolean;
}) {
  const s = STATE_STYLES[state];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${s.bg} ${s.border} ${s.text}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {s.label}
      {isDemo ? ' (Demo)' : ''}
    </span>
  );
}
