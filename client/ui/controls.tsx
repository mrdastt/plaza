// Small shared controls for the Plaza parts: a text button and a pulsing "working" dot.
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { PartProps } from "../host";
import { useReducedMotion } from "./motion";
import { font, icon, radius, rows, scaled, space } from "./tokens";

type Theme = PartProps["theme"];

export function TextButton(props: {
  theme: Theme;
  compact: boolean;
  text: string;
  label?: string;
  icon?: string;
  /** Filled: the main action of a card. */
  strong?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const { colors } = props.theme;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label ?? props.text}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: space.s1,
        minHeight: props.compact ? rows.touch : 28,
        paddingHorizontal: space.s3,
        borderRadius: radius.r1,
        borderWidth: 1,
        borderColor: props.strong ? colors.foreground : colors.border,
        backgroundColor: props.strong ? colors.foreground : "transparent",
        opacity: props.disabled ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      {props.icon ? <Icon name={props.icon} size={icon.inline} color={props.strong ? colors.surface0 : colors.foregroundMuted} /> : null}
      <Text style={{ ...font(props.theme, "label"), color: props.strong ? colors.surface0 : colors.foreground }}>{props.text}</Text>
    </Pressable>
  );
}

/** An icon that grows with the text and sits on the middle of its first line, however many follow. */
export function LineIcon({ theme, role, name, size = icon.inline, color }: { theme: Theme; role: Parameters<typeof font>[1]; name: string; size?: number; color: string }) {
  return (
    <View style={{ height: font(theme, role).lineHeight, flexShrink: 0, justifyContent: "center" }}>
      <Icon name={name} size={scaled(theme, size)} color={color} />
    </View>
  );
}

/** A small dot that pulses gently while a chat works; still with reduced motion on. */
export function WorkingDot({ color, size = 8 }: { color: string; size?: number }) {
  const reduced = useReducedMotion();
  const value = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(value, { toValue: 0.45, duration: 900, useNativeDriver: false }),
        Animated.timing(value, { toValue: 1, duration: 900, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      value.setValue(1);
    };
  }, [value, reduced]);
  return <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity: value }} />;
}
