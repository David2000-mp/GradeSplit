import { useId } from 'react';

/**
 * INTENZA symbol: three right-aligned bars (brand guidelines §04).
 * Geometry measured from the official artwork; replace with the master vector when available.
 * `mono` renders a single flat colour (monochrome version, §05).
 */
export function IntenzaMark({ size = 20, mono = false }: { size?: number; mono?: boolean }) {
  const uid = useId().replace(/:/g, '');
  const bars = [
    { x: 54, y: 0, w: 111, h: 36, from: '#FFC000', to: '#FF6A00' },
    { x: 27, y: 45, w: 138, h: 36, from: '#FFA800', to: '#FF2200' },
    { x: 0, y: 90, w: 165, h: 34, from: '#E04E00', to: '#6A0500' },
  ];
  return (
    <svg
      viewBox="0 0 165 124"
      width={size * (165 / 124)}
      height={size}
      role="img"
      aria-label="INTENZA"
      className="intenza-mark"
    >
      {!mono && (
        <defs>
          {bars.map((b, i) => (
            <linearGradient key={i} id={`${uid}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={b.from} />
              <stop offset="1" stopColor={b.to} />
            </linearGradient>
          ))}
        </defs>
      )}
      {bars.map((b, i) => (
        <rect
          key={i}
          x={b.x}
          y={b.y}
          width={b.w}
          height={b.h}
          rx="2"
          fill={mono ? 'currentColor' : `url(#${uid}-${i})`}
        />
      ))}
    </svg>
  );
}
