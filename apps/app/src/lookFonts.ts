// Every font file a look can use, by the family name the styles refer to.
// Importing one of these gives only the asset's reference: nothing is read
// until a look that uses it is loaded (`loadFonts`), so a device downloads or
// registers only the faces of the look it is showing.

import { Anton_400Regular } from "@expo-google-fonts/anton/400Regular";
import { Archivo_300Light } from "@expo-google-fonts/archivo/300Light";
import { Archivo_400Regular } from "@expo-google-fonts/archivo/400Regular";
import { Archivo_500Medium } from "@expo-google-fonts/archivo/500Medium";
import { Archivo_600SemiBold } from "@expo-google-fonts/archivo/600SemiBold";
import { Archivo_700Bold } from "@expo-google-fonts/archivo/700Bold";
import { ArchivoNarrow_400Regular } from "@expo-google-fonts/archivo-narrow/400Regular";
import { ArchivoNarrow_500Medium } from "@expo-google-fonts/archivo-narrow/500Medium";
import { ArchivoNarrow_600SemiBold } from "@expo-google-fonts/archivo-narrow/600SemiBold";
import { ArchivoNarrow_700Bold } from "@expo-google-fonts/archivo-narrow/700Bold";
import { BodoniModa_500Medium_Italic } from "@expo-google-fonts/bodoni-moda/500Medium_Italic";
import { BricolageGrotesque_300Light } from "@expo-google-fonts/bricolage-grotesque/300Light";
import { BricolageGrotesque_400Regular } from "@expo-google-fonts/bricolage-grotesque/400Regular";
import { BricolageGrotesque_500Medium } from "@expo-google-fonts/bricolage-grotesque/500Medium";
import { BricolageGrotesque_600SemiBold } from "@expo-google-fonts/bricolage-grotesque/600SemiBold";
import { BricolageGrotesque_700Bold } from "@expo-google-fonts/bricolage-grotesque/700Bold";
import { Caveat_400Regular } from "@expo-google-fonts/caveat/400Regular";
import { Caveat_700Bold } from "@expo-google-fonts/caveat/700Bold";
import { CormorantGaramond_500Medium_Italic } from "@expo-google-fonts/cormorant-garamond/500Medium_Italic";
import { DMMono_400Regular } from "@expo-google-fonts/dm-mono/400Regular";
import { DMSans_300Light } from "@expo-google-fonts/dm-sans/300Light";
import { DMSans_400Regular } from "@expo-google-fonts/dm-sans/400Regular";
import { DMSans_500Medium } from "@expo-google-fonts/dm-sans/500Medium";
import { DMSans_600SemiBold } from "@expo-google-fonts/dm-sans/600SemiBold";
import { DMSans_700Bold } from "@expo-google-fonts/dm-sans/700Bold";
import { EBGaramond_400Regular } from "@expo-google-fonts/eb-garamond/400Regular";
import { EBGaramond_400Regular_Italic } from "@expo-google-fonts/eb-garamond/400Regular_Italic";
import { EBGaramond_500Medium } from "@expo-google-fonts/eb-garamond/500Medium";
import { EBGaramond_600SemiBold } from "@expo-google-fonts/eb-garamond/600SemiBold";
import { EBGaramond_700Bold } from "@expo-google-fonts/eb-garamond/700Bold";
import { Figtree_300Light } from "@expo-google-fonts/figtree/300Light";
import { Figtree_400Regular } from "@expo-google-fonts/figtree/400Regular";
import { Figtree_500Medium } from "@expo-google-fonts/figtree/500Medium";
import { Figtree_600SemiBold } from "@expo-google-fonts/figtree/600SemiBold";
import { Figtree_700Bold } from "@expo-google-fonts/figtree/700Bold";
import { Fraunces_800ExtraBold } from "@expo-google-fonts/fraunces/800ExtraBold";
import { Geist_300Light } from "@expo-google-fonts/geist/300Light";
import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_500Medium } from "@expo-google-fonts/geist/500Medium";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";
import { Geist_700Bold } from "@expo-google-fonts/geist/700Bold";
import { HankenGrotesk_300Light } from "@expo-google-fonts/hanken-grotesk/300Light";
import { HankenGrotesk_400Regular } from "@expo-google-fonts/hanken-grotesk/400Regular";
import { HankenGrotesk_500Medium } from "@expo-google-fonts/hanken-grotesk/500Medium";
import { HankenGrotesk_600SemiBold } from "@expo-google-fonts/hanken-grotesk/600SemiBold";
import { HankenGrotesk_700Bold } from "@expo-google-fonts/hanken-grotesk/700Bold";
import { Inter_300Light } from "@expo-google-fonts/inter/300Light";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { InstrumentSerif_400Regular_Italic } from "@expo-google-fonts/instrument-serif/400Regular_Italic";
import { Literata_400Regular } from "@expo-google-fonts/literata/400Regular";
import { Literata_400Regular_Italic } from "@expo-google-fonts/literata/400Regular_Italic";
import { Newsreader_500Medium_Italic } from "@expo-google-fonts/newsreader/500Medium_Italic";
import { Nunito_300Light } from "@expo-google-fonts/nunito/300Light";
import { Nunito_400Regular } from "@expo-google-fonts/nunito/400Regular";
import { Nunito_500Medium } from "@expo-google-fonts/nunito/500Medium";
import { Nunito_600SemiBold } from "@expo-google-fonts/nunito/600SemiBold";
import { Nunito_700Bold } from "@expo-google-fonts/nunito/700Bold";
import { PlayfairDisplay_900Black_Italic } from "@expo-google-fonts/playfair-display/900Black_Italic";
import { SpecialElite_400Regular } from "@expo-google-fonts/special-elite/400Regular";
import { Syne_800ExtraBold } from "@expo-google-fonts/syne/800ExtraBold";
import { loadAsync } from "expo-font";

export const FONT_FILES = {
  Anton_400Regular,
  Archivo_300Light,
  Archivo_400Regular,
  Archivo_500Medium,
  Archivo_600SemiBold,
  Archivo_700Bold,
  ArchivoNarrow_400Regular,
  ArchivoNarrow_500Medium,
  ArchivoNarrow_600SemiBold,
  ArchivoNarrow_700Bold,
  BodoniModa_500Medium_Italic,
  BricolageGrotesque_300Light,
  BricolageGrotesque_400Regular,
  BricolageGrotesque_500Medium,
  BricolageGrotesque_600SemiBold,
  BricolageGrotesque_700Bold,
  Caveat_400Regular,
  Caveat_700Bold,
  CormorantGaramond_500Medium_Italic,
  DMMono_400Regular,
  DMSans_300Light,
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
  EBGaramond_400Regular,
  EBGaramond_400Regular_Italic,
  EBGaramond_500Medium,
  EBGaramond_600SemiBold,
  EBGaramond_700Bold,
  Figtree_300Light,
  Figtree_400Regular,
  Figtree_500Medium,
  Figtree_600SemiBold,
  Figtree_700Bold,
  Fraunces_800ExtraBold,
  Geist_300Light,
  Geist_400Regular,
  Geist_500Medium,
  Geist_600SemiBold,
  Geist_700Bold,
  HankenGrotesk_300Light,
  HankenGrotesk_400Regular,
  HankenGrotesk_500Medium,
  HankenGrotesk_600SemiBold,
  HankenGrotesk_700Bold,
  Inter_300Light,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  InstrumentSerif_400Regular_Italic,
  Literata_400Regular,
  Literata_400Regular_Italic,
  Newsreader_500Medium_Italic,
  Nunito_300Light,
  Nunito_400Regular,
  Nunito_500Medium,
  Nunito_600SemiBold,
  Nunito_700Bold,
  PlayfairDisplay_900Black_Italic,
  SpecialElite_400Regular,
  Syne_800ExtraBold,
} as const;

export type FontName = keyof typeof FONT_FILES;

/**
 * Loads these faces. Resolves either way: a face that fails to load falls back
 * to the system's, which is better than a look that never appears.
 */
export async function loadFonts(names: Iterable<FontName>): Promise<void> {
  const map: Record<string, number> = {};
  for (const name of new Set(names)) map[name] = FONT_FILES[name];
  await Promise.all(Object.entries(map).map(([name, file]) => loadAsync({ [name]: file }).catch(() => undefined)));
}
