/** The second-factor QR code. The API sends it as SVG markup from this same origin. */
export function QrCode({ svg }: { svg: string }) {
  return (
    <div
      aria-label="QR code for your authenticator app"
      role="img"
      className="qr"
      style={{ width: 176, padding: 10, borderRadius: 10, background: "#fff", boxSizing: "border-box" }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
