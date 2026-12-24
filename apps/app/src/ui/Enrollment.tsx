import { QrCode } from "./QrCode";
import { T } from "./Text";

/** What an authenticator app needs to add the journal: the QR code, and the same key to type by hand. */
export function Enrollment({ svg, secret }: { svg: string; secret: string }) {
  return (
    <>
      <QrCode svg={svg} />
      <T variant="small" soft>
        Can't scan? Enter this key by hand:{" "}
        <T variant="small" weight="bold" selectable testID="otp-secret">
          {secret}
        </T>
      </T>
    </>
  );
}
