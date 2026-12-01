import { describe, expect, it } from "vitest";
import { hasUserinfo, isWebUrl, maskPassword } from "../../../engines/terminal/webUrl";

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

describe("hasUserinfo", () => {
  it("finds a username, with or without a password", () => {
    for (const uri of [
      "http://user:pass@192.0.2.10/",
      "http://user@192.0.2.10/",
      "https://:pass@192.0.2.10",
      "http://user:@192.0.2.10:8080/a?b#c",
      "http://us%40er:p@ss@192.0.2.10/",
      "HTTP://admin:admin@192.0.2.10",
    ]) {
      expect(hasUserinfo(uri), uri).toBe(true);
    }
  });

  it("finds none when no @ comes before the path, query or fragment", () => {
    for (const uri of [
      "http://192.0.2.10/",
      "http://@192.0.2.10/",
      "http://192.0.2.10/login?next=user@example.test",
      "http://192.0.2.10/~user@host",
      "http://192.0.2.10#user:pass@x",
      "http://192.0.2.10\\user:pass@x",
      "ftp://user:pass@192.0.2.10/",
    ]) {
      expect(hasUserinfo(uri), uri).toBe(false);
    }
  });

  it("agrees with the WHATWG URL parser on which part is the userinfo", () => {
    for (const uri of ["http://a:b@c@192.0.2.10/", "http://user@192.0.2.10?x@y", "http://192.0.2.10/p@q", "http://user:pass@192.0.2.10"]) {
      const url = new URL(uri);
      expect(hasUserinfo(uri), uri).toBe(url.username !== "" || url.password !== "");
    }
  });
});

describe("maskPassword", () => {
  it("replaces only the password with the mask and keeps everything else as written", () => {
    expect(maskPassword("http://user:s3cr%23t@192.0.2.10:8080/a%20b/?q=1#f", "****")).toBe("http://user:****@192.0.2.10:8080/a%20b/?q=1#f");
    expect(maskPassword("https://:pass@192.0.2.10", "****")).toBe("https://:****@192.0.2.10");
    expect(maskPassword("http://a:b@c@192.0.2.10/", "****")).toBe("http://a:****@192.0.2.10/");
  });

  it("leaves a URL with no password alone", () => {
    for (const uri of ["http://user@192.0.2.10/", "http://192.0.2.10/", "http://192.0.2.10/?u=a:b@c", "ftp://user:pass@192.0.2.10/"]) {
      expect(maskPassword(uri, "****")).toBe(uri);
    }
  });
});
