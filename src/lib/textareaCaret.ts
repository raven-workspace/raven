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

/** Where a caret sits inside a textarea's text: from the textarea's border box, as if it weren't scrolled. */
export interface CaretOffset {
  left: number;
  top: number;
  height: number;
}

/**
 * Where offset `index` of a textarea's text sits, for anchoring a popover under the caret's line. Measured once, on an
 * off-screen copy of the textarea that wraps the same way: it lays out the text up to the caret, so it is too dear to
 * run per frame. Valid while the text and the textarea's width stay as they are.
 */
export function textareaCaretOffset(ta: HTMLTextAreaElement, index: number): CaretOffset {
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
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const offset = { left: marker.offsetLeft, top: marker.offsetTop, height: marker.offsetHeight || parseFloat(style.lineHeight) || 0 };
  mirror.remove();
  return offset;
}

/**
 * The caret at `offset` on screen: a zero-width rect one line tall, in viewport coordinates, from the textarea's box and
 * scroll as they are now. Cheap enough to read every frame, so a popover anchored to it follows the textarea's scroll.
 */
export function textareaCaretRect(ta: HTMLTextAreaElement, offset: CaretOffset): DOMRect {
  const box = ta.getBoundingClientRect();
  return new DOMRect(box.left + offset.left - ta.scrollLeft, box.top + offset.top - ta.scrollTop, 0, offset.height);
}
