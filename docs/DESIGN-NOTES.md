# Design notes

## Contrast target

Text and controls aim for at least 4.5:1 contrast (WCAG AA) in every theme, in the active and the inactive window.

## Known deviations

| Where | Measured | Target | Why it stays | Decided |
|---|---|---|---|---|
| Outline sidebar rows, inactive window, light appearance | 3.37:1 (ink #858586 on #f4f4f5, 1x display) | 4.5:1 | macOS dims the whole system sidebar layer when a window is not frontmost, and Finder's sidebar renders the same way. In dark appearance the inactive rows measure 5.17:1, pixel-identical to Finder (ink #a2a3a3 on #2e3132). Three fixes were tried and measured, and none changed the result: a non-vibrant label (3.09:1); an explicit 85% black/white colour (2.49:1, because the system dims the layer, not the colour); and forcing the sidebar material to stay active (identical pixels). Only replacing the system sidebar (`NSSplitViewItem(sidebarWithViewController:)`) with a plain pane would reach 4.5:1, and that gives up the standard macOS sidebar look. | 2026-12-16: keep system parity (reviewed). |

How it was measured: a window capture (`screencapture -l`) of a background window opened with `open -g`, then the darkest ink pixel of each row against the row background. The same meter run on Finder's inactive sidebar gives the matching values above.
