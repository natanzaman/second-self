import { View } from "react-native";
import { SvgXml } from "react-native-svg";

/** The second-factor QR code. The API sends it as SVG markup. */
export function QrCode({ svg }: { svg: string }) {
  return (
    <View style={{ width: 176, padding: 10, borderRadius: 10, backgroundColor: "#fff" }}>
      <SvgXml xml={svg} width="100%" height={156} />
    </View>
  );
}
