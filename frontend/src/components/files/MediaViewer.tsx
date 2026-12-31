import { useEffect, useRef, useState } from 'react';
import { Gauge, Music } from 'lucide-react';
import { Loading } from '../ui';
import { Fallback, toolbarClass } from './Fallback';
import type { OpenedFile } from './types';
import { useConversion } from './useConversion';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
/** No browser plays these: they are converted right away instead of after a failed attempt. */
const NEVER_NATIVE = new Set(['avi', 'wma', 'amr']);

/** AudioPlayer and VideoPlayer: the browser's own controls (timeline, volume, full screen) plus speed and conversion. */
export default function MediaViewer({ file }: { file: OpenedFile }) {
  const [unplayable, setUnplayable] = useState(NEVER_NATIVE.has(file.ext));
  const [speed, setSpeed] = useState(1);
  const [broken, setBroken] = useState(false);
  const el = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const canConvert = file.convert === 'media';
  const made = useConversion(file.fileRef, unplayable && canConvert);
  const src = unplayable ? made.url : file.urls.view;

  useEffect(() => {
    if (el.current) el.current.playbackRate = speed;
  }, [speed, src]);

  if (broken || made.error) return <Fallback file={file} message={made.error ?? 'This recording is damaged and cannot be played.'} />;
  if (unplayable && !canConvert)
    return <Fallback file={file} message={file.fileRef ? `Your browser cannot play this ${file.ext.toUpperCase()} file. Download it to play it on your device.` : 'This format can be played after the file is uploaded.'} />;
  if (!src)
    return (
      <div className="m-auto text-center">
        <Loading label="Converting for playback…" />
        <p className="-mt-12 text-xs text-ink-muted">Your browser cannot play this format directly. Long videos take a few minutes, only the first time.</p>
      </div>
    );

  const failed = () => (unplayable ? setBroken(true) : setUnplayable(true));
  const props = { ref: el, src, controls: true, preload: 'metadata' as const, onError: failed, onPlay: () => el.current && (el.current.playbackRate = speed) };
  return (
    <>
      <div className={toolbarClass}>
        <Gauge className="ml-auto h-4 w-4 text-ink-muted" />
        <label className="flex items-center gap-1.5 text-ink-muted">
          Speed
          <select className="input !w-auto !py-1 text-xs" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
      </div>
      {file.category === 'audio' ? (
        <div className="m-auto flex w-full max-w-lg flex-col items-center gap-6 p-6">
          <div className="grid h-28 w-28 place-items-center rounded-full bg-mint text-forest">
            <Music className="h-12 w-12" />
          </div>
          <audio {...props} className="w-full" />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-navy p-0 sm:p-3">
          {/* Sound without a picture: the browser lacks the video codec (often HEVC from phones). */}
          <video {...props} playsInline className="max-h-full max-w-full" onLoadedMetadata={(e) => !unplayable && !e.currentTarget.videoWidth && canConvert && setUnplayable(true)} />
        </div>
      )}
    </>
  );
}
