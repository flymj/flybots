export type Rect = { top: number; bottom: number; left: number; right: number };

export type PanelPlacement = {
	top?: number;
	bottom?: number;
	left: number;
	maxHeight: number;
	above: boolean;
};

const MIN_PANEL_HEIGHT = 96;
const GAP = 8;

/** Clamps to the visual viewport, flips above controls near the bottom edge and limits height to the available side. */
export function placePanel(control: Rect, panel: { width: number; height: number }, viewport: { width: number; height: number }): PanelPlacement {
	const left = Math.max(GAP, Math.min(control.left, viewport.width - panel.width - GAP));
	const below = viewport.height - control.bottom - GAP;
	const above = control.top - GAP;
	const flip = below < panel.height && above > below;
	const maxHeight = Math.max(MIN_PANEL_HEIGHT, flip ? above : below);
	return flip
		? { bottom: viewport.height - control.top + GAP, left, maxHeight, above: true }
		: { top: control.bottom + GAP, left, maxHeight, above: false };
}
