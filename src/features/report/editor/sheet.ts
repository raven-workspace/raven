import type { CSSProperties } from "react";
import { coverGeometry, EDITOR_BODY_PX, sheetGeometry } from "../../../engines/report/index";

const sheet = sheetGeometry();
const cover = coverGeometry();

/**
 * The report page's sheet (design spec §5.7, Page) as the custom properties page.css reads: the printed US Letter page
 * at the editor's scale, so the width, margins and measure come from the export's own millimetres and points. The
 * body size the scale is taken from is set here too, so the type and the sheet can't drift apart.
 */
export const SHEET_STYLE = {
  "--sheet-body": `${EDITOR_BODY_PX}px`,
  "--sheet-width": `${sheet.width}px`,
  "--sheet-margin-x": `${sheet.marginX}px`,
  "--sheet-margin-top": `${sheet.marginTop}px`,
  "--sheet-margin-bottom": `${sheet.marginBottom}px`,
} as CSSProperties;

/**
 * The cover (design spec §5.7, Details): the sheet plus the front page's own lengths, from the export's millimetres and
 * points (coverGeometry), so the cover is laid out as `reportTypst` prints it.
 */
export const COVER_STYLE = {
  ...SHEET_STYLE,
  "--cover-height": `${cover.height}px`,
  "--cover-top": `${cover.top}px`,
  "--cover-title": `${cover.title}px`,
  "--cover-rule-above": `${cover.ruleAbove}px`,
  "--cover-rule-below": `${cover.ruleBelow}px`,
  "--cover-label": `${cover.label}px`,
  "--cover-row-gap": `${cover.rowGap}px`,
} as CSSProperties;
