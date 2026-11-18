import type { Rect } from "./panel-position";

const MIRROR_PROPERTIES = [
	"direction",
	"boxSizing",
	"width",
	"overflowX",
	"overflowY",
	"borderTopWidth",
	"borderRightWidth",
	"borderBottomWidth",
	"borderLeftWidth",
	"paddingTop",
	"paddingRight",
	"paddingBottom",
	"paddingLeft",
	"fontStyle",
	"fontVariant",
	"fontWeight",
	"fontStretch",
	"fontSize",
	"lineHeight",
	"fontFamily",
	"textAlign",
	"textTransform",
	"textIndent",
	"letterSpacing",
	"wordSpacing",
] as const;

/** Viewport rect of the caret inside a text control, so the candidate panel can sit beside it. */
export function caretRect(element: HTMLTextAreaElement | HTMLInputElement): Rect {
	const host = element.getBoundingClientRect();
	const start = element.selectionStart ?? element.value.length;
	const computed = getComputedStyle(element);
	const mirror = document.createElement("div");
	const style = mirror.style;
	style.position = "absolute";
	style.visibility = "hidden";
	style.whiteSpace = element instanceof HTMLTextAreaElement ? "pre-wrap" : "pre";
	style.wordWrap = "break-word";
	style.top = "0";
	style.left = "0";
	for (const property of MIRROR_PROPERTIES) style[property] = computed[property];
	style.width = `${element.offsetWidth}px`;
	mirror.textContent = element.value.slice(0, start);
	const mark = document.createElement("span");
	mark.textContent = element.value.slice(start, start + 1) || "\u200b";
	mirror.append(mark);
	document.body.append(mirror);
	const origin = mirror.getBoundingClientRect();
	const markRect = mark.getBoundingClientRect();
	mirror.remove();
	const top = host.top + (markRect.top - origin.top) - element.scrollTop;
	const left = host.left + (markRect.left - origin.left) - element.scrollLeft;
	const height = markRect.height || Number.parseFloat(computed.lineHeight) || 16;
	return { top, bottom: top + height, left, right: left + Math.max(markRect.width, 1) };
}
