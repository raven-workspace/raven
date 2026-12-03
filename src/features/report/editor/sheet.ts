import type { CSSProperties } from "react";
import { EDITOR_BODY_PX, sheetGeometry } from "../../../engines/report/index";

const sheet = sheetGeometry();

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
