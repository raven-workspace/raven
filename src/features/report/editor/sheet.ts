import type { CSSProperties } from "react";
import { sheetGeometry } from "../../../engines/report/index";

const sheet = sheetGeometry();

/**
 * The report page's sheet (design spec §5.7, Page) as the custom properties page.css reads: the printed US Letter page
 * at the editor's scale, so the width, margins and measure come from the export's own millimetres and points.
 */
export const SHEET_STYLE = {
  "--sheet-width": `${sheet.width}px`,
  "--sheet-margin-x": `${sheet.marginX}px`,
  "--sheet-margin-top": `${sheet.marginTop}px`,
  "--sheet-margin-bottom": `${sheet.marginBottom}px`,
} as CSSProperties;
