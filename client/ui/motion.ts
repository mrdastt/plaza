// The system's reduced-motion setting, following later changes. With it on, Plaza moves nothing.
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo?.isReduceMotionEnabled?.()
      .then((on) => alive && setReduced(on))
      .catch(() => undefined);
    const subscription = AccessibilityInfo?.addEventListener?.("reduceMotionChanged", setReduced);
    return () => {
      alive = false;
      subscription?.remove();
    };
  }, []);
  return reduced;
}
