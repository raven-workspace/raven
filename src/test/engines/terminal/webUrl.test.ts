import { describe, expect, it } from "vitest";
import { isWebUrl } from "../../../engines/terminal/webUrl";

describe("isWebUrl", () => {
  it("accepts http and https URLs, in any case", () => {
    for (const uri of ["http://192.0.2.10/", "https://forge.example.test/login", "HTTPS://forge.example.test/"]) {
      expect(isWebUrl(uri)).toBe(true);
    }
  });

  it("rejects every other scheme and anything that only contains a URL", () => {
    for (const uri of ["file:///etc/passwd", "javascript:alert(1)", "obsidian://open?vault=x", "ftp://192.0.2.10/", "http:/x", " http://192.0.2.10/", "xhttp://192.0.2.10/"]) {
      expect(isWebUrl(uri)).toBe(false);
    }
  });
});
