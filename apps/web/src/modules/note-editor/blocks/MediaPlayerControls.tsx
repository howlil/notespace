import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Download,
  FileText,
  Library,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { AnchoredPopover, IconButton, MenuDivider, MenuItem, cn } from "../../../shared/ui";
import { formatTimestamp } from "../model/doc/note-media";

export const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export type AudioPlayerBarProps = {
  src: string;
  label: string;
  initialSeconds?: number;
  audioRef?: React.MutableRefObject<HTMLAudioElement | null>;
  onTimeUpdate?: (seconds: number) => void;
  onAddToLibrary?: () => void;
  onGenerateTranscript?: () => void;
  extraMenuItems?: ReactNode;
};

export function AudioPlayerBar({
  src,
  label,
  initialSeconds = 0,
  audioRef: externalRef,
  onTimeUpdate,
  onAddToLibrary,
  onGenerateTranscript,
  extraMenuItems,
}: AudioPlayerBarProps) {
  const internalRef = useRef<HTMLAudioElement | null>(null);
  const setAudioRef = useCallback((el: HTMLAudioElement | null) => {
    internalRef.current = el;
    if (externalRef) externalRef.current = el;
  }, [externalRef]);

  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(initialSeconds);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState<number>(1);
  const [menuOpen, setMenuOpen] = useState(false);
  const [speedSubmenuOpen, setSpeedSubmenuOpen] = useState(false);
  const menuAnchorRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = internalRef.current;
    if (!el) return;
    el.playbackRate = speed;
  }, [speed]);

  const togglePlay = () => {
    const el = internalRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      if (el.ended) el.currentTime = 0;
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const handleSeek = (clientX: number, rect: DOMRect) => {
    const el = internalRef.current;
    if (!el || !duration || rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const next = ratio * duration;
    el.currentTime = next;
    setCurrentTime(next);
    setEnded(false);
  };

  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div
      className="pointer-events-auto relative flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-ink"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <audio
        ref={setAudioRef}
        preload="metadata"
        src={src}
        muted={muted}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration)) setDuration(el.duration);
          if (initialSeconds > 0) el.currentTime = initialSeconds;
        }}
        onPlay={() => {
          setPlaying(true);
          setEnded(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setEnded(true);
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          onTimeUpdate?.(Math.floor(t));
        }}
        className="hidden"
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        aria-label={ended ? "Replay audio" : playing ? "Pause audio" : "Play audio"}
        onClick={togglePlay}
      >
        {ended ? (
          <RotateCcw className="size-3.5" aria-hidden="true" />
        ) : playing ? (
          <Pause className="size-3.5" aria-hidden="true" />
        ) : (
          <Play className="size-3.5" aria-hidden="true" />
        )}
      </IconButton>

      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted">
        {formatTimestamp(currentTime)} / {formatTimestamp(duration)}
      </span>

      <div
        role="slider"
        tabIndex={0}
        aria-label="Audio progress"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        onClick={(e) => handleSeek(e.clientX, e.currentTarget.getBoundingClientRect())}
        onKeyDown={(e) => {
          const el = internalRef.current;
          if (!el) return;
          if (e.key === "ArrowRight") {
            el.currentTime = Math.min(duration, el.currentTime + 5);
          } else if (e.key === "ArrowLeft") {
            el.currentTime = Math.max(0, el.currentTime - 5);
          }
        }}
        className="relative h-2 flex-1 cursor-pointer rounded-full bg-canvas"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-75"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        aria-label={muted ? "Unmute" : "Mute"}
        onClick={() => setMuted((m) => !m)}
      >
        {muted || volume === 0 ? (
          <VolumeX className="size-3.5 text-muted" aria-hidden="true" />
        ) : (
          <Volume2 className="size-3.5 text-muted" aria-hidden="true" />
        )}
      </IconButton>

      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={muted ? 0 : volume}
        aria-label="Volume"
        onChange={(e) => {
          const v = Number.parseFloat(e.target.value);
          setVolume(v);
          setMuted(v === 0);
          if (internalRef.current) internalRef.current.volume = v;
        }}
        className="w-12 accent-[var(--accent)] max-[420px]:hidden"
      />

      <IconButton
        ref={menuAnchorRef}
        type="button"
        variant="ghost"
        size="xs"
        active={menuOpen}
        aria-label="Audio options"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => {
          setMenuOpen((v) => !v);
          setSpeedSubmenuOpen(false);
        }}
      >
        <MoreHorizontal className="size-3.5" aria-hidden="true" />
      </IconButton>

      <AnchoredPopover
        open={menuOpen}
        anchorRef={menuAnchorRef}
        onClose={() => {
          setMenuOpen(false);
          setSpeedSubmenuOpen(false);
        }}
        width={196}
        height={speedSubmenuOpen ? 248 : 168}
        horizontalAlignment="end"
        role="menu"
        aria-label="Audio options"
        className="p-1"
      >
        {speedSubmenuOpen ? (
          <div className="grid gap-0.5 text-xs">
            <button
              type="button"
              onClick={() => setSpeedSubmenuOpen(false)}
              className="flex items-center justify-between rounded-md px-2 py-1 text-left text-2xs font-medium text-muted hover:bg-tint hover:text-ink"
            >
              <span>← Playback speed</span>
              <span>{speed === 1 ? "Normal" : `${speed}x`}</span>
            </button>
            <MenuDivider />
            {PLAYBACK_SPEEDS.map((opt) => (
              <MenuItem
                key={opt}
                label={opt === 1 ? "Normal (1x)" : `${opt}x`}
                active={speed === opt}
                onClick={() => {
                  setSpeed(opt);
                  setMenuOpen(false);
                  setSpeedSubmenuOpen(false);
                }}
              />
            ))}
          </div>
        ) : (
          <div className="grid gap-0.5 text-xs">
            <MenuItem
              label={`Playback speed · ${speed === 1 ? "Normal" : `${speed}x`}`}
              onClick={() => setSpeedSubmenuOpen(true)}
            />
            <a
              href={src}
              download={label || "audio"}
              onClick={() => setMenuOpen(false)}
              className={cn(
                "flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-ink transition-colors hover:bg-tint",
              )}
            >
              <Download className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
              <span>Download audio</span>
            </a>
            {onAddToLibrary && (
              <MenuItem
                icon={<Library className="size-3.5" aria-hidden="true" />}
                label="Add to Card Library"
                onClick={() => {
                  setMenuOpen(false);
                  onAddToLibrary();
                }}
              />
            )}
            {onGenerateTranscript && (
              <MenuItem
                icon={<FileText className="size-3.5" aria-hidden="true" />}
                label="Generate transcript"
                onClick={() => {
                  setMenuOpen(false);
                  onGenerateTranscript();
                }}
              />
            )}
            {extraMenuItems}
          </div>
        )}
      </AnchoredPopover>
    </div>
  );
}
