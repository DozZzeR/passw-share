import qrcode from 'qrcode-generator';

const QUIET = 4;

/**
 * QR code drawn locally as inline SVG: the value never leaves the page. Always dark on white, whatever
 * the theme, because phone cameras need that contrast. No inline styles (the CSP forbids them).
 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  const size = count + QUIET * 2;
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) path += `M${col + QUIET} ${row + QUIET}h1v1h-1z`;
    }
  }
  return (
    <svg role="img" aria-label={label} className="pws-qr" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
