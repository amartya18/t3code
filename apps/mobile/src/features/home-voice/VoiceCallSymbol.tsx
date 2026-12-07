import { SymbolView, type SFSymbol } from "expo-symbols";
import { withUniwind } from "uniwind";

export const VoiceCallSymbol = withUniwind(function VoiceCallSymbol(props: {
  readonly name: SFSymbol;
  readonly size: number;
  readonly tintColor?: string;
}) {
  return <SymbolView name={props.name} size={props.size} tintColor={props.tintColor} />;
});
