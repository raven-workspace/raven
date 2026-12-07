/** The textarea styles that decide where its text wraps and sits, copied onto the measuring mirror. */
const MIRRORED = [
  "boxSizing",
  "width",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontFeatureSettings",
  "fontVariantLigatures",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "textIndent",
  "textTransform",
  "wordSpacing",
  "whiteSpace",
  "overflowWrap",
  "wordBreak",
] as const;

/**
 * Where offset `index` of a textarea's text sits on screen: a zero-width rect one line tall, in viewport coordinates,
 * for anchoring a popover under the caret's line. Measured on an off-screen copy of the textarea that wraps the same
 * way, then moved by the textarea's own scroll. Read live: a popover anchored to it is placed again from it whenever it
 * re-positions (the closing popover does so every frame, so it follows the textarea's scroll).
 */
export function textareaCaretRect(ta: HTMLTextAreaElement, index: number): DOMRect {
  const style = getComputedStyle(ta);
  const mirror = document.createElement("div");
  for (const p of MIRRORED) mirror.style[p] = style[p];
  mirror.style.position = "absolute";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.style.visibility = "hidden";
  mirror.style.overflow = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.textContent = ta.value.slice(0, index);
  const marker = document.createElement("span");
  // A zero-width space: the marker takes the line's height without moving the text after it.
  marker.textContent = "​";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const top = marker.offsetTop;
  const left = marker.offsetLeft;
  const lineHeight = marker.offsetHeight || parseFloat(style.lineHeight) || 0;
  mirror.remove();
  const box = ta.getBoundingClientRect();
  return new DOMRect(box.left + left - ta.scrollLeft, box.top + top - ta.scrollTop, 0, lineHeight);
}
