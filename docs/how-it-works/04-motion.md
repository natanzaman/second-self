Last verified: 2026-12-24

# Motion

What it does: the app's few movements, the same in all twelve looks. They read the look's colours only, change nothing but transform and opacity, and hold still under reduced motion.

1. `apps/app/src/ui/motionValues.ts` holds the numbers (durations, springs, the rise, the press scale) and the tab bar maths. It imports no React Native, so `apps/app/test/motion.test.ts` checks it.
2. `apps/app/src/ui/Motion.tsx` puts them to work with React Native's `Animated`: `usePressScale` (a button gives to 0.97), `Enter` (200 ms fade with an 8 pt rise), `LookFade` (240 ms fade when the look changes), `Slide` (the tab indicator's spring).
3. `Button`, `Choices` and `Disclosure` in `apps/app/src/ui/controls.tsx` use them; `Shell.tsx` draws one sliding tab indicator and wraps each `Screen`'s content in `Enter`, replayed when the path changes; `app/_layout.tsx` wraps the app in `LookFade` and asks the native stack for a 180 ms fade.
4. `apps/app/src/ui/Tap.tsx` (rows, cards and look swatches give a little and dim), `Pop.tsx` (a tick pops when it changes) and `Key.tsx` (the big key springs, a ring breathes while recording, the dot pops into a square) follow the same rules, with their numbers in `tapValues.ts`, `popValues.ts` and `keyMotion.ts`.
5. Reduced motion is one subscription kept in `reducedMotionStore.ts`; `useReducedMotion` (in `InkTrace.tsx`) reads it. A `Screen` replays its entrance only when the path becomes another place (`enterTrigger`), not when an entry opens or closes on top.

Invariants: no layout property is animated; nothing is unmounted or remounted to animate; nothing rests at opacity 0; reduced motion (the phone's setting, the browser's `prefers-reduced-motion`) means no movement.

Failure modes: the indicator is not drawn until the bar has been measured; a browser check that photographs a screen within 200 ms of arriving can catch it mid-fade.
